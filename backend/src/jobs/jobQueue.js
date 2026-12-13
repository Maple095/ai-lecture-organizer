import { query as defaultQuery } from '../db/index.js';
import { config } from '../config/index.js';
import { encryptJson, decryptJson } from '../utils/secretBox.js';

/**
 * PostgreSQL 背景工作佇列。
 *
 * 用 `FOR UPDATE SKIP LOCKED` 讓多個 worker 安全地搶工作，不需要額外架 Redis。
 * 工作狀態：queued → running → done / failed（可重試的錯誤會回到 queued 並延後執行）。
 */

// 這些錯誤重跑也不會成功，直接標為失敗
const NON_RETRYABLE = ['DOCUMENT_NOT_FOUND', 'FILE_NOT_FOUND', 'FILE_CORRUPTED', 'UNSUPPORTED', 'CONCURRENT_MUTATION', 'EMBEDDING_NOT_CONFIGURED'];

export function isRetryableError(err) {
  const msg = String(err?.message || '');
  return !NON_RETRYABLE.some((code) => msg.startsWith(code));
}

/** 指數退避：30 秒、60 秒、120 秒…最多 30 分鐘 */
export function backoffSeconds(attempts) {
  return Math.min(30 * 2 ** Math.max(0, attempts - 1), 30 * 60);
}

/**
 * 排入一個工作。同一份文件、同一種類型尚未開始的舊工作會被取代。
 * @param {{ type: string, documentId?: string, userId?: string, payload?: object|null }} params
 */
export async function enqueueJob({ type, documentId = null, userId = null, payload = null }, query = defaultQuery) {
  const encrypted = payload ? encryptJson(payload) : null;
  if (documentId) {
    await query(
      `DELETE FROM processing_jobs WHERE document_id = $1 AND job_type = $2 AND status = 'queued';`,
      [documentId, type]
    );
  }
  const res = await query(
    `INSERT INTO processing_jobs (job_type, document_id, user_id, status, max_attempts, payload_encrypted)
     VALUES ($1, $2, $3, 'queued', $4, $5)
     RETURNING id, job_type, status, created_at;`,
    [type, documentId, userId, config.jobs.maxAttempts, encrypted]
  );
  return res.rows[0];
}

/**
 * 把「解析文件」排進佇列（使用者的 API Key 會加密保存）
 */
export function enqueueDocumentProcessing({ documentId, userId, apiKey = null, baseUrl = null }, query = defaultQuery) {
  const payload = apiKey || baseUrl ? { apiKey, baseUrl } : null;
  return enqueueJob({ type: 'process_document', documentId, userId, payload }, query);
}

/** 把「建立語意搜尋向量」排進佇列 */
export function enqueueDocumentEmbedding({ documentId, userId }, query = defaultQuery) {
  return enqueueJob({ type: 'embed_document', documentId, userId }, query);
}

/**
 * 搶下一個可以執行的工作；沒有工作時回傳 null。
 * 卡在 running 太久（worker 當機或 Render 重啟）的工作也會被重新領取。
 */
export async function claimNextJob(workerId, { staleAfterMs = config.jobs.staleAfterMs } = {}, query = defaultQuery) {
  const res = await query(
    `UPDATE processing_jobs
        SET status = 'running',
            attempts = attempts + 1,
            locked_at = NOW(),
            locked_by = $1,
            updated_at = NOW()
      WHERE id = (
        SELECT id FROM processing_jobs
         WHERE (status = 'queued' AND run_after <= NOW())
            OR (status = 'running' AND locked_at < NOW() - ($2::int * INTERVAL '1 millisecond'))
         ORDER BY run_after ASC, created_at ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 1
      )
      RETURNING id, job_type, document_id, user_id, attempts, max_attempts, payload_encrypted;`,
    [workerId, staleAfterMs]
  );
  const job = res.rows[0];
  if (!job) return null;
  let payload = {};
  try {
    payload = decryptJson(job.payload_encrypted) || {};
  } catch {
    payload = {};
  }
  return {
    id: job.id,
    type: job.job_type,
    documentId: job.document_id,
    userId: job.user_id,
    attempts: job.attempts,
    maxAttempts: job.max_attempts,
    payload,
  };
}

export async function completeJob(jobId, query = defaultQuery) {
  await query(
    `UPDATE processing_jobs
        SET status = 'done', finished_at = NOW(), updated_at = NOW(),
            locked_at = NULL, locked_by = NULL, payload_encrypted = NULL, last_error = NULL
      WHERE id = $1;`,
    [jobId]
  );
}

/**
 * 工作失敗：可重試且次數未滿就延後重跑，否則標為 failed 並清掉加密的 API Key
 * @returns {Promise<'retry'|'failed'>}
 */
export async function failJob(job, err, query = defaultQuery) {
  const message = String(err?.message || err).slice(0, 2000);
  if (isRetryableError(err) && job.attempts < job.maxAttempts) {
    const delay = backoffSeconds(job.attempts);
    await query(
      `UPDATE processing_jobs
          SET status = 'queued', run_after = NOW() + ($2::int * INTERVAL '1 second'),
              locked_at = NULL, locked_by = NULL, last_error = $3, updated_at = NOW()
        WHERE id = $1;`,
      [job.id, delay, message]
    );
    // 讓前端顯示「等待重試」而不是「失敗」
    if (job.documentId && (job.type || 'process_document') === 'process_document') {
      await query(
        `UPDATE documents SET status = 'pending', error_message = $2, updated_at = NOW() WHERE id = $1;`,
        [job.documentId, `第 ${job.attempts} 次解析失敗，${delay} 秒後自動重試：${message}`]
      ).catch(() => {});
    }
    return 'retry';
  }
  await query(
    `UPDATE processing_jobs
        SET status = 'failed', finished_at = NOW(), updated_at = NOW(),
            locked_at = NULL, locked_by = NULL, payload_encrypted = NULL, last_error = $2
      WHERE id = $1;`,
    [job.id, message]
  );
  return 'failed';
}

/** 佇列統計（給健康檢查與報告展示用） */
export async function getQueueStats(query = defaultQuery) {
  const res = await query(
    `SELECT status, COUNT(*)::int AS count FROM processing_jobs GROUP BY status;`
  );
  const stats = { queued: 0, running: 0, done: 0, failed: 0 };
  for (const row of res.rows) stats[row.status] = row.count;
  return stats;
}

/** 某份文件最新一筆工作的狀態 */
export async function getLatestJobForDocument(documentId, userId, query = defaultQuery) {
  const res = await query(
    `SELECT id, status, attempts, max_attempts, run_after, last_error, created_at, finished_at
       FROM processing_jobs
      WHERE document_id = $1 AND user_id = $2
      ORDER BY created_at DESC
      LIMIT 1;`,
    [documentId, userId]
  );
  return res.rows[0] || null;
}
