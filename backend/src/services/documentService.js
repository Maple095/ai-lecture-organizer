import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { query } from '../db/index.js';
import { storageAdapter } from '../storage/index.js';
import { isS3Configured, putS3Object, deleteS3Object } from '../storage/s3Client.js';

const MAX_DB_BLOB_BYTES = 100 * 1024 * 1024; // 100MB PostgreSQL 備援上限

export const MEDIA_EXTENSIONS = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
};

// 支援之副檔名與對應 MIME 類型白名單
export const ALLOWED_EXTENSIONS = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.csv': 'text/csv',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  ...MEDIA_EXTENSIONS,
};

export const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 一般文件上限 10 MB
export const MAX_MEDIA_FILE_SIZE_BYTES = 500 * 1024 * 1024; // 教學影片／音訊上限 500 MB

/**
 * 標準化文件標籤陣列 (支援字串、逗號分隔字串、JSON 陣列或字串陣列)
 * @param {string|string[]|null|undefined} rawTags
 * @returns {string[]}
 */
export function normalizeTags(rawTags) {
  if (!rawTags) return [];

  let items = [];
  if (Array.isArray(rawTags)) {
    items = rawTags;
  } else if (typeof rawTags === 'string') {
    const trimmed = rawTags.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        items = Array.isArray(parsed) ? parsed : [trimmed];
      } catch {
        items = trimmed.split(/[,，]+/);
      }
    } else {
      items = trimmed.split(/[,，]+/);
    }
  } else {
    return [];
  }

  const seen = new Set();
  const result = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const tag = item.trim().slice(0, 50);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    result.push(tag);
    if (result.length >= 20) break;
  }
  return result;
}

/**
 * 修復 Multer 在解析 multipart/form-data 時因預設 latin1 編碼導致的中文檔名亂碼問題
 * (例如 '3.2 è¬›ç¾©.pdf' 或 '3.2 æ•¸åˆ—èˆ‡ç´šæ•¸.pdf' 還原為 '3.2 數列與級數.pdf')
 * 
 * 重要：若字串本身已經含有 Unicode 字元 (charCode > 255，如 '數' 0x6578)，
 * 絕不可再經由 Buffer.from(filename, 'latin1') 轉換，否則 0x6578 & 0xFF 會被截斷為 0x78 ('x')，
 * 導致中文字元被直接洗成英文字母 'x'！
 * @param {string} filename 
 * @returns {string} 正確 UTF-8 編碼之檔名
 */
export function fixFilenameEncoding(filename) {
  if (!filename || typeof filename !== 'string') return '';
  
  // 若已包含非 Latin-1 字元 (如標準中文字、日韓文)，表示已經是完整 UTF-8 Unicode 字串，直接返回
  if (/[^\x00-\xFF]/.test(filename)) {
    return filename;
  }

  try {
    const decoded = Buffer.from(filename, 'latin1').toString('utf8');
    // 解碼後無無效 UTF-8 替代字元 (\uFFFD) 且確實包含多位元組非 ASCII 字元時，才採納還原結果
    if (!decoded.includes('\uFFFD') && /[^\x00-\x7F]/.test(decoded)) {
      return decoded;
    }
  } catch {
    // 忽略解碼異常，安全回退
  }
  return filename;
}

/**
 * 安全處理檔名：移除危險字元（如路徑穿越、null byte、斜線等），但完整保留所有 UTF-8 中文字元
 * 嚴禁將非 ASCII 字元替換為 x 或英數，保留所有繁體/簡體中文、日韓文、空格與標準符號
 * @param {string} filename
 * @returns {string} 安全且完整保留中文字元的檔名
 */
export function sanitizeFilename(filename) {
  if (!filename || typeof filename !== 'string') return 'unnamed_document';
  
  // 1. 還原可能被 latin1 誤譯的 UTF-8 中文檔名
  const decoded = fixFilenameEncoding(filename);

  // 2. 僅過濾真正具安全風險的路徑穿越或作業系統危險控制字元 (保留中文字元、空格、括號、底線等)
  let clean = decoded
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, '') // 移除 ASCII 控制字元
    .replace(/[/\\]/g, '_')                        // 斜線轉為底線防止路徑遍歷注入
    .replace(/^\.+/, '')                           // 移除開頭點防止隱藏檔
    .trim();

  return clean || 'unnamed_document';
}

export function normalizeDocCategory(docCategory, filename = '', tags = []) {
  if (docCategory !== undefined && docCategory !== null && String(docCategory).trim() !== '') {
    const clean = String(docCategory).trim().toLowerCase();
    if (clean === 'exam' || clean === 'lecture' || clean === 'note') {
      return clean;
    }
    const err = new Error('無效的文件類型（僅支援 lecture、exam 或 note）');
    err.code = 'INVALID_DOC_CATEGORY';
    err.status = 400;
    throw err;
  }
  const examPattern = /考古題|期中考|期末考|歷屆/;
  if (examPattern.test(filename || '')) return 'exam';
  if (Array.isArray(tags) && tags.some((t) => examPattern.test(String(t)))) return 'exam';
  return 'lecture';
}

/**
 * 上傳並保存原始講義檔案
 * @param {Object} params
 * @param {string} params.userId
 * @param {Object} params.file - multer file 物件 (包含 buffer, originalname, size, mimetype)
 * @param {string} [params.courseId]
 * @param {Array<string>} [params.tags]
 * @param {string} [params.docCategory] - 'lecture' 或 'exam'
 * @returns {Promise<Object>} 建立之 Document 資料表物件
 */
export async function uploadDocument({ userId, file, courseId = null, tags = [], docCategory = null, isNotebookAsset = false }) {
  if (!file) {
    const err = new Error('請選擇要上傳的檔案');
    err.code = 'NO_FILE_PROVIDED';
    err.status = 400;
    throw err;
  }

  // 若有指定課程，驗證課程存在且屬於目前使用者
  const normalizedCourseId = courseId && courseId !== 'uncategorized' ? courseId : null;
  if (normalizedCourseId) {
    const courseRes = await query(
      'SELECT id FROM courses WHERE id = $1 AND user_id = $2',
      [normalizedCourseId, userId]
    );
    if (courseRes.rowCount === 0) {
      const err = new Error('指定的課程資料夾不存在或您無權限使用');
      err.code = 'COURSE_NOT_FOUND';
      err.status = 404;
      throw err;
    }
  }

  const normalizedTags = normalizeTags(tags);

  // 完整保留並安全處理繁簡中文檔名（絕對不將中文轉為 x）
  const originalFilename = sanitizeFilename(file.originalname);
  file.originalname = originalFilename;
  const resolvedDocCategory = normalizeDocCategory(docCategory, originalFilename, normalizedTags);

  // 1. 副檔名與格式檢查
  const ext = path.extname(originalFilename).toLowerCase();
  if (!ALLOWED_EXTENSIONS[ext]) {
    const err = new Error(`不支援的檔案格式: ${ext}。目前支援: PDF, DOCX, XLSX, PPTX, TXT, MD, CSV, 圖片, MP4, WEBM, MP3, M4A`);
    err.code = 'UNSUPPORTED_FILE_TYPE';
    err.status = 400;
    throw err;
  }

  // 2. 檔案大小檢查（一般文件 10MB、影片／音訊 500MB）
  const isMedia = Boolean(MEDIA_EXTENSIONS[ext]);
  const maxAllowedBytes = isMedia ? MAX_MEDIA_FILE_SIZE_BYTES : MAX_FILE_SIZE_BYTES;
  if (file.size > maxAllowedBytes) {
    const err = new Error(isMedia ? '影片／音訊檔案大小不可超過 500MB' : '檔案大小不可超過 10MB');
    err.code = 'FILE_TOO_LARGE';
    err.status = 400;
    throw err;
  }

  const mimeType = ALLOWED_EXTENSIONS[ext] || file.mimetype || 'application/octet-stream';
  const docId = uuidv4();
  const fileStorageName = `${uuidv4()}${ext}`;
  const relativePath = path.posix.join('users', userId, docId, fileStorageName);

  // 3. 持久化寫入儲存層：若有磁碟暫存路徑 (file.path) 則串流寫入避免大檔佔滿 RAM
  let saveResult;
  let dbFileData = null;
  let blobBuffer = null;
  let storageKey = null;

  if (file.path) {
    saveResult = await storageAdapter.saveFile(relativePath, fs.createReadStream(file.path));
    if (isS3Configured()) {
      await putS3Object({ key: relativePath, filePath: file.path, contentType: mimeType });
      storageKey = relativePath;
    } else if (saveResult.size <= MAX_DB_BLOB_BYTES) {
      blobBuffer = await fs.promises.readFile(file.path);
      if (!isMedia && saveResult.size <= MAX_FILE_SIZE_BYTES) {
        dbFileData = blobBuffer;
      }
    }
  } else {
    const fileBuffer = Buffer.isBuffer(file.buffer) ? file.buffer : Buffer.from(file.buffer);
    saveResult = await storageAdapter.saveFile(relativePath, fileBuffer);
    if (isS3Configured()) {
      await putS3Object({ key: relativePath, buffer: fileBuffer, contentType: mimeType });
      storageKey = relativePath;
    } else if (saveResult.size <= MAX_DB_BLOB_BYTES) {
      blobBuffer = fileBuffer;
      if (!isMedia || saveResult.size <= MAX_FILE_SIZE_BYTES) {
        dbFileData = fileBuffer;
      }
    }
  }

  const initialStatus = isNotebookAsset ? 'completed' : 'pending';
  const initialProgress = isNotebookAsset ? 100 : 0;

  // 4. 寫入 documents 資料表與 document_blobs（<= 100MB 影音與 PDF 皆於 PG 備援）
  const insertSql = `
    INSERT INTO documents (
      id, user_id, course_id, original_filename, storage_path, storage_key, file_size,
      mime_type, file_extension, checksum_sha256, status, processing_progress,
      processing_version, retry_count, reprocess_count, tags, file_data, doc_category, is_notebook_asset
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 1, 0, 0, $13, $14, $15, $16)
    RETURNING id, user_id, course_id, original_filename, storage_path, storage_key, file_size,
              mime_type, file_extension, checksum_sha256, status, processing_version,
              tags, doc_category, is_notebook_asset, created_at, updated_at;
  `;

  try {
    const res = await query(insertSql, [
      docId,
      userId,
      normalizedCourseId,
      originalFilename,
      saveResult.storagePath,
      storageKey,
      saveResult.size,
      mimeType,
      ext,
      saveResult.checksum,
      initialStatus,
      initialProgress,
      normalizedTags,
      dbFileData,
      resolvedDocCategory,
      Boolean(isNotebookAsset),
    ]);

    if (blobBuffer && !storageKey) {
      try {
        await query(
          `INSERT INTO document_blobs (document_id, mime_type, file_size, data)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (document_id) DO UPDATE
           SET mime_type = EXCLUDED.mime_type, file_size = EXCLUDED.file_size, data = EXCLUDED.data;`,
          [docId, mimeType, saveResult.size, blobBuffer]
        );
      } catch (blobErr) {
        console.warn('[Upload] document_blobs insert skipped/failed:', blobErr.message);
      }
    }

    return res.rows[0];
  } catch (err) {
    // 若 DB 寫入失敗，執行補償刪除已寫入實體檔案
    await storageAdapter.deleteFile(relativePath);
    throw err;
  }
}

const SORT_FIELD_MAP = {
  created_at: 'created_at',
  updated_at: 'updated_at',
  original_filename: 'original_filename',
  file_size: 'file_size',
};

/**
 * 查詢使用者文件清單 (嚴格多租戶 user_id 隔離 + 課程/標籤/關鍵字篩選與排序)
 */
export async function listDocuments({
  userId,
  courseId,
  tag,
  keyword,
  status,
  fileType,
  sortBy = 'created_at',
  sortOrder = 'DESC',
  page = 1,
  limit = 20,
}) {
  const p = Math.max(1, parseInt(page, 10) || 1);
  const l = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  const offset = (p - 1) * l;

  const conditions = ['user_id = $1', '(is_notebook_asset IS FALSE OR is_notebook_asset IS NULL)'];
  const params = [userId];

  if (courseId === 'uncategorized') {
    conditions.push('course_id IS NULL');
  } else if (courseId && courseId !== 'all') {
    params.push(courseId);
    conditions.push(`course_id = $${params.length}`);
  }

  if (tag && typeof tag === 'string' && tag.trim()) {
    params.push(tag.trim());
    conditions.push(`$${params.length} = ANY(tags)`);
  }

  if (status && typeof status === 'string' && status.trim()) {
    params.push(status.trim());
    conditions.push(`status = $${params.length}`);
  }

  if (fileType && typeof fileType === 'string' && fileType.trim()) {
    const normalizedExt = fileType.trim().startsWith('.')
      ? fileType.trim().toLowerCase()
      : `.${fileType.trim().toLowerCase()}`;
    params.push(normalizedExt);
    conditions.push(`file_extension = $${params.length}`);
  }

  if (keyword && typeof keyword === 'string' && keyword.trim()) {
    const kw = keyword.trim();
    params.push(`%${kw}%`);
    const likeIdx = params.length;
    params.push(kw);
    const tsIdx = params.length;
    conditions.push(`(
      original_filename ILIKE $${likeIdx}
      OR EXISTS (SELECT 1 FROM unnest(tags) AS t WHERE t ILIKE $${likeIdx})
      OR EXISTS (
        SELECT 1 FROM document_chunks dc
        WHERE dc.document_id = documents.id
          AND dc.user_id = documents.user_id
          AND (dc.search_vector @@ plainto_tsquery('simple', $${tsIdx}) OR dc.content ILIKE $${likeIdx})
      )
    )`);
  }

  const safeSortField = SORT_FIELD_MAP[sortBy] || 'created_at';
  const safeSortOrder = String(sortOrder).toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

  const whereClause = conditions.join(' AND ');

  const countSql = `SELECT COUNT(*) AS total FROM documents WHERE ${whereClause};`;
  const countRes = await query(countSql, params);
  const total = parseInt(countRes.rows[0].total, 10);

  params.push(l);
  const limitParamIdx = params.length;
  params.push(offset);
  const offsetParamIdx = params.length;

  const dataSql = `
    SELECT id, user_id, course_id, original_filename, file_size, mime_type,
           file_extension, checksum_sha256, status, error_message, tags,
           page_count, ocr_used, processing_progress, doc_category,
           file_type, media_type, source_url, youtube_video_id,
           (SELECT name FROM courses WHERE id = documents.course_id AND user_id = documents.user_id) AS course_name,
           (SELECT color FROM courses WHERE id = documents.course_id AND user_id = documents.user_id) AS course_color,
           created_at, updated_at
    FROM documents
    WHERE ${whereClause}
    ORDER BY ${safeSortField} ${safeSortOrder}
    LIMIT $${limitParamIdx} OFFSET $${offsetParamIdx};
  `;
  const dataRes = await query(dataSql, params);

  let binaryIdSet = new Set();
  if (dataRes.rows.length > 0) {
    try {
      const ids = dataRes.rows.map((r) => r.id);
      const binRes = await query(
        `SELECT id FROM documents WHERE user_id = $1 AND id = ANY($2::uuid[]) AND file_data IS NOT NULL;`,
        [userId, ids]
      );
      binaryIdSet = new Set((binRes.rows || []).map((r) => r.id));
    } catch {
      // ignore if mocked query returns empty
    }
  }

  const items = dataRes.rows.map((row) => ({
    ...row,
    hasBinary: binaryIdSet.has(row.id),
  }));

  return {
    items,
    total,
    page: p,
    limit: l,
  };
}

/**
 * 更新文件所屬課程、標籤與類型 (多租戶隔離)
 */
export async function updateDocumentMetadata({ id, userId, courseId, tags, docCategory }) {
  const existing = await getDocumentById({ id, userId });

  let nextCourseId = existing.course_id;
  if (courseId !== undefined) {
    if (!courseId || courseId === 'uncategorized') {
      nextCourseId = null;
    } else {
      const courseRes = await query(
        'SELECT id FROM courses WHERE id = $1 AND user_id = $2',
        [courseId, userId]
      );
      if (courseRes.rowCount === 0) {
        const err = new Error('指定的課程資料夾不存在或您無權限使用');
        err.code = 'COURSE_NOT_FOUND';
        err.status = 404;
        throw err;
      }
      nextCourseId = courseId;
    }
  }

  const nextTags = tags !== undefined ? normalizeTags(tags) : (existing.tags || []);
  const nextDocCategory = docCategory !== undefined
    ? normalizeDocCategory(docCategory, existing.original_filename, nextTags)
    : (existing.doc_category || 'lecture');

  const updateSql = `
    UPDATE documents
    SET course_id = $1, tags = $2, doc_category = $3, updated_at = NOW()
    WHERE id = $4 AND user_id = $5
    RETURNING id, user_id, course_id, original_filename, file_size, mime_type,
              file_extension, checksum_sha256, status, error_message, tags, doc_category,
              (SELECT name FROM courses WHERE id = documents.course_id AND user_id = documents.user_id) AS course_name,
              (SELECT color FROM courses WHERE id = documents.course_id AND user_id = documents.user_id) AS course_color,
              created_at, updated_at;
  `;
  const res = await query(updateSql, [nextCourseId, nextTags, nextDocCategory, id, userId]);
  return res.rows[0];
}

/**
 * 取得單一文件詳細資訊 (校驗 user_id 防止 IDOR)
 * @param {Object} params
 * @param {string} params.id
 * @param {string} params.userId
 * @returns {Promise<Object>}
 */
export async function getDocumentById({ id, userId }) {
  const sql = `
    SELECT id, user_id, course_id, original_filename, storage_path, storage_key, file_size,
           mime_type, file_extension, checksum_sha256, status, error_message,
           tags, doc_category, file_type, media_type, source_url, youtube_video_id,
           processing_version, retry_count, reprocess_count, created_at, updated_at
    FROM documents
    WHERE id = $1 AND user_id = $2;
  `;
  const res = await query(sql, [id, userId]);
  if (res.rowCount === 0) {
    const err = new Error('查無此文件或您無權限存取');
    err.code = 'DOCUMENT_NOT_FOUND';
    err.status = 404;
    throw err;
  }
  return res.rows[0];
}

/**
 * 刪除文件與實體檔案 (多租戶隔離)
 * @param {Object} params
 * @param {string} params.id
 * @param {string} params.userId
 * @returns {Promise<boolean>}
 */
export async function deleteDocument({ id, userId }) {
  // 1. 刪除資料庫記錄 (外鍵關聯之 chunks, summaries 將自動 CASCADE 刪除)
  const deleteSql = `
    DELETE FROM documents
    WHERE id = $1 AND user_id = $2
    RETURNING storage_path, storage_key;
  `;
  const res = await query(deleteSql, [id, userId]);
  if (res.rowCount === 0) {
    const err = new Error('查無此文件或您無權限刪除');
    err.code = 'DOCUMENT_NOT_FOUND';
    err.status = 404;
    throw err;
  }

  const storagePath = res.rows[0].storage_path;
  const storageKey = res.rows[0].storage_key;
  if (storageKey && isS3Configured()) {
    await deleteS3Object({ key: storageKey }).catch(() => false);
  }

  // 2. 刪除實體檔案；若刪除失敗則寫入 storage_cleanup_jobs 補償
  const deleted = await storageAdapter.deleteFile(storagePath);
  if (!deleted) {
    try {
      await query(
        `INSERT INTO storage_cleanup_jobs (storage_path, reason, status) VALUES ($1, 'doc_deleted_cleanup', 'pending')`,
        [storagePath]
      );
    } catch (cleanupErr) {
      console.error('[Cleanup Job Insert Error]:', cleanupErr.message);
    }
  }

  return true;
}

/**
 * 僅針對單一文件查詢資料庫中暫存的二進位內容 (BYTEA)
 * @param {Object} params
 * @param {string} params.id
 * @param {string} params.userId
 * @returns {Promise<{ fileData: Buffer|null, mimeType: string|null, fileSize: number|null }>}
 */
export async function getDocumentBinary({ id, userId }) {
  try {
    const blobRes = await query(
      `SELECT db.data, db.mime_type, db.file_size
       FROM document_blobs db
       INNER JOIN documents d ON d.id = db.document_id
       WHERE db.document_id = $1 AND d.user_id = $2;`,
      [id, userId]
    );
    if (blobRes.rowCount > 0 && blobRes.rows[0].data) {
      const bRow = blobRes.rows[0];
      return {
        fileData: Buffer.isBuffer(bRow.data) ? bRow.data : Buffer.from(bRow.data),
        mimeType: bRow.mime_type || null,
        fileSize: bRow.file_size ?? null,
      };
    }
  } catch {
    // fallback to documents.file_data
  }

  const sql = `
    SELECT file_data, mime_type, file_size
    FROM documents
    WHERE id = $1 AND user_id = $2;
  `;
  const res = await query(sql, [id, userId]);
  if (res.rowCount === 0) {
    return { fileData: null, mimeType: null, fileSize: null };
  }
  const row = res.rows[0];
  return {
    fileData: row.file_data ? (Buffer.isBuffer(row.file_data) ? row.file_data : Buffer.from(row.file_data)) : null,
    mimeType: row.mime_type || null,
    fileSize: row.file_size ?? null,
  };
}

/**
 * 重新綁定遺失的原檔（保留既有的逐字稿、切片與 AI 問答索引）
 */
export async function rebindDocumentFile({ id, userId, file }) {
  if (!file) {
    const err = new Error('請選擇要重新綁定的檔案');
    err.code = 'NO_FILE_PROVIDED';
    err.status = 400;
    throw err;
  }
  const doc = await getDocumentById({ id, userId });
  const ext = path.extname(sanitizeFilename(file.originalname) || doc.original_filename || '').toLowerCase()
    || doc.file_extension
    || '.mp4';
  const mimeType = ALLOWED_EXTENSIONS[ext] || file.mimetype || doc.mime_type || 'application/octet-stream';
  const relativePath = doc.storage_path || path.posix.join('users', userId, id, `${uuidv4()}${ext}`);

  let saveResult;
  let blobBuffer = null;
  let storageKey = doc.storage_key || null;

  if (file.path) {
    saveResult = await storageAdapter.saveFile(relativePath, fs.createReadStream(file.path));
    if (isS3Configured()) {
      await putS3Object({ key: relativePath, filePath: file.path, contentType: mimeType });
      storageKey = relativePath;
    } else if (saveResult.size <= MAX_DB_BLOB_BYTES) {
      blobBuffer = await fs.promises.readFile(file.path);
    }
  } else {
    const fileBuffer = Buffer.isBuffer(file.buffer) ? file.buffer : Buffer.from(file.buffer);
    saveResult = await storageAdapter.saveFile(relativePath, fileBuffer);
    if (isS3Configured()) {
      await putS3Object({ key: relativePath, buffer: fileBuffer, contentType: mimeType });
      storageKey = relativePath;
    } else if (saveResult.size <= MAX_DB_BLOB_BYTES) {
      blobBuffer = fileBuffer;
    }
  }

  const updateRes = await query(
    `UPDATE documents
     SET storage_path = $1,
         storage_key = $2,
         file_size = $3,
         mime_type = $4,
         checksum_sha256 = $5,
         updated_at = NOW()
     WHERE id = $6 AND user_id = $7
     RETURNING id, user_id, course_id, original_filename, storage_path, storage_key, file_size,
               mime_type, file_extension, checksum_sha256, status, updated_at;`,
    [saveResult.storagePath, storageKey, saveResult.size, mimeType, saveResult.checksum, id, userId]
  );

  if (blobBuffer && !storageKey) {
    try {
      await query(
        `INSERT INTO document_blobs (document_id, mime_type, file_size, data)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (document_id) DO UPDATE
         SET mime_type = EXCLUDED.mime_type, file_size = EXCLUDED.file_size, data = EXCLUDED.data;`,
        [id, mimeType, saveResult.size, blobBuffer]
      );
    } catch (blobErr) {
      console.warn('[Rebind] document_blobs upsert failed:', blobErr.message);
    }
  }

  return updateRes.rows[0];
}

const RENDER_DB_LIMIT_BYTES = 1073741824; // 1 GB

/**
 * 查詢資料庫總容量與目前使用者的二進位檔案佔用空間
 * @param {string} userId
 * @returns {Promise<{ dbUsedBytes: number, dbLimitBytes: number, userBinaryBytes: number, documentCount: number }>}
 */
export async function getDatabaseStorageUsage(userId) {
  const dbRes = await query('SELECT pg_database_size(current_database())::bigint AS db_bytes;');
  const userRes = await query(
    `SELECT COUNT(*)::int AS document_count,
            COALESCE(SUM(file_size), 0)::bigint AS total_file_bytes,
            COALESCE(SUM(OCTET_LENGTH(file_data)), 0)::bigint AS user_binary_bytes
     FROM documents
     WHERE user_id = $1;`,
    [userId]
  );

  const dbUsedBytes = Number(dbRes.rows[0]?.db_bytes || 0);
  const userRow = userRes.rows[0] || {};
  return {
    dbUsedBytes,
    dbLimitBytes: RENDER_DB_LIMIT_BYTES,
    userBinaryBytes: Number(userRow.user_binary_bytes || 0),
    totalFileBytes: Number(userRow.total_file_bytes || 0),
    documentCount: Number(userRow.document_count || 0),
  };
}

/**
 * 釋放單筆講義的原始檔案 (file_data = NULL 並刪除暫存實體檔)，保留純文字切片與索引
 * @param {Object} params
 * @param {string} params.id
 * @param {string} params.userId
 */
export async function releaseDocumentBinary({ id, userId }) {
  const updateSql = `
    UPDATE documents
    SET file_data = NULL, updated_at = NOW()
    WHERE id = $1 AND user_id = $2
    RETURNING id, storage_path;
  `;
  const res = await query(updateSql, [id, userId]);
  if (res.rowCount === 0) {
    const err = new Error('查無此文件或您無權限操作');
    err.code = 'DOCUMENT_NOT_FOUND';
    err.status = 404;
    throw err;
  }

  const storagePath = res.rows[0].storage_path;
  if (storagePath) {
    await storageAdapter.deleteFile(storagePath).catch(() => false);
  }

  return {
    id: res.rows[0].id,
    hasBinary: false,
    released: true,
  };
}

/**
 * 查詢單一文件的文字切片與時間戳記列表 (多租戶隔離)
 */
export async function getDocumentChunks({ id, userId }) {
  await getDocumentById({ id, userId });
  const sql = `
    SELECT id, chunk_index, content, source_location, page_number, timestamp_seconds
    FROM document_chunks
    WHERE document_id = $1 AND user_id = $2
    ORDER BY chunk_index ASC;
  `;
  const res = await query(sql, [id, userId]);
  return res.rows;
}
