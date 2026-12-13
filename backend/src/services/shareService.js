import crypto from 'crypto';
import { query as defaultQuery } from '../db/index.js';

/**
 * 課程唯讀分享連結
 *
 * - token 是 32 bytes 隨機值（base64url），資料庫只存 SHA-256，資料庫外洩也無法反推連結。
 * - 連結只能讀取該課程的講義清單、文字內容與（可選）原檔，不能修改任何資料。
 * - 擁有者可設定到期日，也可隨時撤銷。
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_RE = /^[A-Za-z0-9_-]{32,64}$/;

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function httpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function mapShare(row) {
  return {
    id: row.id,
    courseId: row.course_id,
    allowDownload: row.allow_download,
    viewCount: row.view_count,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    lastViewedAt: row.last_viewed_at,
    createdAt: row.created_at,
    active: !row.revoked_at && (!row.expires_at || new Date(row.expires_at) > new Date()),
  };
}

async function assertCourseOwner(courseId, userId, query) {
  if (!UUID_RE.test(String(courseId))) throw httpError(404, 'NOT_FOUND', '找不到課程');
  const res = await query(`SELECT id FROM courses WHERE id = $1 AND user_id = $2;`, [courseId, userId]);
  if (res.rowCount === 0) throw httpError(404, 'NOT_FOUND', '找不到課程');
}

/**
 * 建立分享連結；回傳的 token 只會出現這一次
 */
export async function createShare({ userId, courseId, expiresInDays = null, allowDownload = true }, query = defaultQuery) {
  await assertCourseOwner(courseId, userId, query);
  let expiresAt = null;
  if (expiresInDays !== null && expiresInDays !== undefined && expiresInDays !== '') {
    const days = Number(expiresInDays);
    if (!Number.isFinite(days) || days <= 0 || days > 365) {
      throw httpError(400, 'VALIDATION_ERROR', '有效天數需介於 1~365 天');
    }
    expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  }
  const token = crypto.randomBytes(32).toString('base64url');
  const res = await query(
    `INSERT INTO course_shares (course_id, user_id, token_hash, allow_download, expires_at)
     VALUES ($1, $2, $3, $4, $5) RETURNING *;`,
    [courseId, userId, hashToken(token), allowDownload !== false, expiresAt]
  );
  return { ...mapShare(res.rows[0]), token };
}

export async function listShares({ userId, courseId }, query = defaultQuery) {
  await assertCourseOwner(courseId, userId, query);
  const res = await query(
    `SELECT * FROM course_shares WHERE course_id = $1 AND user_id = $2 ORDER BY created_at DESC;`,
    [courseId, userId]
  );
  return res.rows.map(mapShare);
}

export async function revokeShare({ userId, courseId, shareId }, query = defaultQuery) {
  if (!UUID_RE.test(String(shareId))) throw httpError(404, 'NOT_FOUND', '找不到分享連結');
  const res = await query(
    `UPDATE course_shares SET revoked_at = COALESCE(revoked_at, NOW())
      WHERE id = $1 AND course_id = $2 AND user_id = $3 RETURNING *;`,
    [shareId, courseId, userId]
  );
  if (res.rowCount === 0) throw httpError(404, 'NOT_FOUND', '找不到分享連結');
  return mapShare(res.rows[0]);
}

/**
 * 以 token 找到有效的分享；無效、過期、撤銷一律回 404（不透露原因，避免被探測）
 */
export async function resolveShare(token, query = defaultQuery) {
  if (!TOKEN_RE.test(String(token || ''))) throw httpError(404, 'SHARE_NOT_FOUND', '分享連結無效或已失效');
  const res = await query(
    `SELECT s.*, c.name AS course_name, c.code AS course_code, c.description AS course_description,
            c.color AS course_color, u.display_name AS owner_name
       FROM course_shares s
       JOIN courses c ON c.id = s.course_id AND c.user_id = s.user_id
       JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1
        AND s.revoked_at IS NULL
        AND (s.expires_at IS NULL OR s.expires_at > NOW());`,
    [hashToken(token)]
  );
  if (res.rowCount === 0) throw httpError(404, 'SHARE_NOT_FOUND', '分享連結無效或已失效');
  return res.rows[0];
}

/** 公開頁面：課程資訊與講義清單（同時累計瀏覽次數） */
export async function getSharedCourse(token, query = defaultQuery) {
  const share = await resolveShare(token, query);
  await query(`UPDATE course_shares SET view_count = view_count + 1, last_viewed_at = NOW() WHERE id = $1;`, [share.id]);
  const docs = await query(
    `SELECT id, original_filename, file_extension, mime_type, file_size, page_count, status, created_at
       FROM documents
      WHERE user_id = $1 AND course_id = $2 AND is_notebook_asset IS NOT TRUE
      ORDER BY created_at DESC;`,
    [share.user_id, share.course_id]
  );
  return {
    course: {
      name: share.course_name,
      code: share.course_code,
      description: share.course_description,
      color: share.course_color,
    },
    ownerName: share.owner_name,
    allowDownload: share.allow_download,
    expiresAt: share.expires_at,
    documents: docs.rows,
  };
}

/** 確認文件屬於這個分享的課程，回傳文件資料 */
export async function getSharedDocument(token, documentId, query = defaultQuery) {
  const share = await resolveShare(token, query);
  if (!UUID_RE.test(String(documentId))) throw httpError(404, 'NOT_FOUND', '找不到講義');
  const res = await query(
    `SELECT id, user_id, original_filename, file_extension, mime_type, file_size, storage_path, checksum_sha256
       FROM documents
      WHERE id = $1 AND user_id = $2 AND course_id = $3 AND is_notebook_asset IS NOT TRUE;`,
    [documentId, share.user_id, share.course_id]
  );
  if (res.rowCount === 0) throw httpError(404, 'NOT_FOUND', '找不到講義');
  return { share, doc: res.rows[0] };
}

export async function getSharedDocumentChunks(token, documentId, query = defaultQuery) {
  const { doc } = await getSharedDocument(token, documentId, query);
  const res = await query(
    `SELECT chunk_index, content, page_number, timestamp_seconds
       FROM document_chunks WHERE document_id = $1 ORDER BY chunk_index LIMIT 2000;`,
    [doc.id]
  );
  return { document: { id: doc.id, original_filename: doc.original_filename }, chunks: res.rows };
}
