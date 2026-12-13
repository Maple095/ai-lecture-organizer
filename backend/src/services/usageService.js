import { query as defaultQuery } from '../db/index.js';
import { config } from '../config/index.js';

/**
 * 使用量統計與配額
 * - AI：只有「使用伺服器預設金鑰」的呼叫會計入每日配額；自帶金鑰的使用者不受限，但仍會記錄次數。
 * - 儲存空間：以講義檔案大小（documents.file_size）加總計算，不論存在本機、BYTEA 或 S3。
 */

export function quotaError(code, message) {
  const err = new Error(message);
  err.code = code;
  err.status = 429;
  return err;
}

/** 台灣時間的「今天」起點（配額每天 00:00 重置） */
export function startOfTodayTaipei(now = new Date()) {
  const offsetMs = 8 * 60 * 60 * 1000;
  const local = new Date(now.getTime() + offsetMs);
  local.setUTCHours(0, 0, 0, 0);
  return new Date(local.getTime() - offsetMs);
}

export async function countServerKeyCallsToday(userId, now = new Date(), query = defaultQuery) {
  const res = await query(
    `SELECT COUNT(*)::int AS n FROM ai_usage_events
      WHERE user_id = $1 AND used_server_key = true AND created_at >= $2
        AND (status_code IS NULL OR status_code < 400);`,
    [userId, startOfTodayTaipei(now)]
  );
  return res.rows[0]?.n || 0;
}

export async function recordAiUsage({ userId, feature, usedServerKey, statusCode }, query = defaultQuery) {
  await query(
    `INSERT INTO ai_usage_events (user_id, feature, used_server_key, status_code) VALUES ($1, $2, $3, $4);`,
    [userId, feature, Boolean(usedServerKey), statusCode ?? null]
  );
}

export async function getStorageUsedBytes(userId, query = defaultQuery) {
  const res = await query(
    `SELECT COALESCE(SUM(file_size), 0)::bigint AS bytes, COUNT(*)::int AS docs
       FROM documents WHERE user_id = $1;`,
    [userId]
  );
  return { bytes: Number(res.rows[0]?.bytes || 0), documents: res.rows[0]?.docs || 0 };
}

/** 上傳前檢查容量，超過就拋出 413 */
export async function assertStorageQuota(userId, incomingBytes, query = defaultQuery) {
  const quotaMb = config.quotas.storageMb;
  if (!quotaMb) return;
  let bytes;
  try {
    ({ bytes } = await getStorageUsedBytes(userId, query));
  } catch (err) {
    // 統計查詢失敗時不擋上傳（可用性優先），只記錄警告
    console.warn('[Storage Quota] usage query failed:', err.message);
    return;
  }
  const quotaBytes = quotaMb * 1024 * 1024;
  if (bytes + (incomingBytes || 0) > quotaBytes) {
    const err = new Error(`儲存空間已達上限 ${quotaMb}MB，請先刪除或釋放部分講義原檔`);
    err.code = 'STORAGE_QUOTA_EXCEEDED';
    err.status = 413;
    throw err;
  }
}

/** 使用量儀表板資料 */
export async function getUsageSummary(userId, now = new Date(), query = defaultQuery) {
  const storage = await getStorageUsedBytes(userId, query);
  const byType = await query(
    `SELECT COALESCE(NULLIF(file_extension, ''), '其他') AS ext, COUNT(*)::int AS count,
            COALESCE(SUM(file_size), 0)::bigint AS bytes
       FROM documents WHERE user_id = $1
      GROUP BY 1 ORDER BY bytes DESC LIMIT 10;`,
    [userId]
  );
  const daily = await query(
    `SELECT to_char(date_trunc('day', created_at AT TIME ZONE 'Asia/Taipei'), 'YYYY-MM-DD') AS day,
            COUNT(*)::int AS calls,
            COUNT(*) FILTER (WHERE used_server_key)::int AS server_key_calls
       FROM ai_usage_events
      WHERE user_id = $1 AND created_at >= $2::timestamptz - INTERVAL '30 days'
      GROUP BY 1 ORDER BY 1;`,
    [userId, now]
  );
  const byFeature = await query(
    `SELECT feature, COUNT(*)::int AS calls
       FROM ai_usage_events
      WHERE user_id = $1 AND created_at >= $2::timestamptz - INTERVAL '30 days'
      GROUP BY 1 ORDER BY calls DESC;`,
    [userId, now]
  );
  const todayServer = await countServerKeyCallsToday(userId, now, query);
  const quotaMb = config.quotas.storageMb;
  const dailyQuota = config.quotas.aiDailyServerKey;

  return {
    storage: {
      usedBytes: storage.bytes,
      documents: storage.documents,
      quotaBytes: quotaMb ? quotaMb * 1024 * 1024 : null,
      byType: byType.rows.map((r) => ({ ext: r.ext, count: r.count, bytes: Number(r.bytes) })),
    },
    ai: {
      todayServerKeyCalls: todayServer,
      dailyServerKeyQuota: dailyQuota || null,
      remainingToday: dailyQuota ? Math.max(0, dailyQuota - todayServer) : null,
      last30Days: daily.rows,
      byFeature: byFeature.rows,
    },
  };
}
