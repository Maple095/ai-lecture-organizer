import { Router } from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { HTML_PREVIEW_EXTENSIONS, renderHtmlPreview } from '../services/previewService.js';
import multer from 'multer';
import { requireAuth } from '../middlewares/auth.js';
import {
  uploadDocument,
  listDocuments,
  getDocumentById,
  getDocumentChunks,
  getDocumentBinary,
  getDatabaseStorageUsage,
  releaseDocumentBinary,
  updateDocumentMetadata,
  deleteDocument,
  rebindDocumentFile,
  fixFilenameEncoding,
  sanitizeFilename,
  MAX_MEDIA_FILE_SIZE_BYTES
} from '../services/documentService.js';
import { processDocument } from '../services/pipelineService.js';
import { query } from '../db/index.js';
import { storageAdapter } from '../storage/index.js';
import { isS3Configured, getS3ObjectBuffer } from '../storage/s3Client.js';
import { successResponse, errorResponse } from '../utils/response.js';
import { config } from '../config/index.js';

const router = Router();

// 改用系統暫存目錄 (os.tmpdir) 串流寫入，支援最大 500MB 教學影片／音訊而不撐爆伺服器 RAM
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      cb(null, os.tmpdir());
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      cb(null, `upload-${Date.now()}-${Math.random().toString(36).slice(2, 10)}${ext}`);
    },
  }),
  limits: {
    fileSize: MAX_MEDIA_FILE_SIZE_BYTES,
  },
});

function handleSingleUpload(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (err) {
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        return errorResponse(res, 'FILE_TOO_LARGE', '檔案大小不可超過 500MB', 400);
      }
      return errorResponse(res, err.code || 'UPLOAD_ERROR', err.message || '檔案上傳失敗', 400);
    }
    next();
  });
}

/**
 * 多層檔案讀取與快取還原：
 * 1. 本機磁碟檔案存在 -> 直接回傳 filePath 供 HTTP Range 串流
 * 2. 若已設 S3/R2 且有 storage_key -> 從雲端拉取並快取至本機磁碟
 * 3. 否則查詢 PostgreSQL document_blobs / file_data -> 還原至本機磁碟快取
 */
async function resolveFileForResponse(doc, userId, { skipDbBinary = false } = {}) {
  let safePath = null;
  try {
    safePath = storageAdapter.resolveSafePath(doc.storage_path);
    if (safePath && fs.existsSync(safePath)) {
      const stat = await fs.promises.stat(safePath);
      return {
        filePath: safePath,
        stream: null,
        buffer: null,
        mimeType: doc.mime_type,
        fileSize: stat.size,
      };
    }
  } catch {
    // ignore path resolve error and try fallback
  }

  // 相容單元測試中直接 mock storageAdapter.getFileStream 的情境
  try {
    const stream = storageAdapter.getFileStream(doc.storage_path);
    return { filePath: null, stream, buffer: null, mimeType: doc.mime_type, fileSize: doc.file_size };
  } catch {
    // 1. 嘗試從 S3 / Cloudflare R2 還原（若有設定 S3_BUCKET）
    if (doc.storage_key && isS3Configured()) {
      try {
        const s3Buffer = await getS3ObjectBuffer({ key: doc.storage_key });
        if (doc.storage_path && process.env.NODE_ENV !== 'test') {
          await storageAdapter.saveFile(doc.storage_path, s3Buffer).catch(() => null);
        }
        return {
          filePath: safePath && fs.existsSync(safePath) ? safePath : null,
          stream: null,
          buffer: s3Buffer,
          mimeType: doc.mime_type,
          fileSize: s3Buffer.length,
        };
      } catch (s3Err) {
        console.warn('[Storage] S3 fallback fetch failed:', s3Err.message);
      }
    }

    // 2. 串流端點／影音檔不再查詢 PostgreSQL 二進位欄位，避免資料庫 OOM
    const isMediaDoc = doc.media_type === 'video' || doc.media_type === 'audio'
      || /\.(mp4|webm|mp3|m4a)$/i.test(doc.file_extension || doc.original_filename || '');
    if (skipDbBinary || isMediaDoc) {
      const err = new Error('原檔已於伺服器部署時釋放，請點擊重新上傳');
      err.code = 'FILE_EXPIRED';
      err.status = 404;
      throw err;
    }

    // 3. 一般舊文件回退查詢 documents.file_data
    const bin = await getDocumentBinary({ id: doc.id, userId });
    if (bin.fileData) {
      return {
        filePath: null,
        stream: null,
        buffer: bin.fileData,
        mimeType: bin.mimeType || doc.mime_type,
        fileSize: bin.fileSize ?? bin.fileData.length,
      };
    }

    const err = new Error('此舊檔案已失效，請重新上傳');
    err.code = 'FILE_EXPIRED';
    err.status = 404;
    throw err;
  }
}

/**
 * 支援 HTTP 206 Partial Content (Range) 串流回應，讓 HTML5 <video> 可精準拖拉與程式跳轉時間軸
 */
function sendResolvedWithRange(req, res, { doc, resolved, disposition = 'inline' }) {
  const encodedFilename = encodeURIComponent(doc.original_filename);
  const contentType = resolved.mimeType || doc.mime_type || 'application/octet-stream';
  const totalSize = Number(resolved.fileSize ?? doc.file_size ?? 0);

  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', contentType);
  res.setHeader(
    'Content-Disposition',
    `${disposition}; filename="${encodedFilename}"; filename*=UTF-8''${encodedFilename}`
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (doc.checksum_sha256) {
    res.setHeader('ETag', `"${doc.checksum_sha256}"`);
  }

  const rangeHeader = req.headers?.range;
  const canSlice = Boolean(resolved.filePath || resolved.buffer) && totalSize > 0;

  if (typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=') && canSlice) {
    const [rawStart, rawEnd] = rangeHeader.replace(/^bytes=/, '').split('-');
    let start = rawStart ? parseInt(rawStart, 10) : 0;
    let end = rawEnd ? parseInt(rawEnd, 10) : totalSize - 1;

    if (Number.isNaN(start)) {
      // suffix-byte-range-spec: bytes=-500
      const suffixLen = parseInt(rawEnd, 10);
      start = Math.max(0, totalSize - (Number.isNaN(suffixLen) ? 0 : suffixLen));
      end = totalSize - 1;
    }
    if (Number.isNaN(end) || end >= totalSize) {
      end = totalSize - 1;
    }

    if (start < 0 || start >= totalSize || start > end) {
      res.status(416);
      res.setHeader('Content-Range', `bytes */${totalSize}`);
      return res.end();
    }

    const chunkSize = end - start + 1;
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
    res.setHeader('Content-Length', chunkSize);

    if (resolved.filePath) {
      return fs.createReadStream(resolved.filePath, { start, end }).pipe(res);
    }
    return res.send(resolved.buffer.subarray(start, end + 1));
  }

  res.setHeader('Content-Length', totalSize);
  if (resolved.filePath) {
    return fs.createReadStream(resolved.filePath).pipe(res);
  }
  if (resolved.stream) {
    return resolved.stream.pipe(res);
  }
  return res.send(resolved.buffer);
}

/**
 * 安全執行背景解析任務：確保任何未預期例外都會寫回 status = 'error' 與 error_message，絕不靜默卡死在 pending
 */
function launchBackgroundParse(documentId, { apiKey } = {}) {
  (async () => {
    try {
      await query(
        `UPDATE documents SET status = 'processing', error_message = NULL, updated_at = NOW() WHERE id = $1;`,
        [documentId]
      );
      await processDocument(documentId, { apiKey });
    } catch (err) {
      const msg = err?.message || '背景解析發生未預期錯誤';
      console.warn(`[Background Parse Error] Doc ${documentId}: ${msg}`);
      try {
        await query(
          `UPDATE documents SET status = 'error', error_message = $1, updated_at = NOW() WHERE id = $2;`,
          [msg, documentId]
        );
      } catch (dbErr) {
        console.error(`[Background Parse DB Update Error] Doc ${documentId}:`, dbErr.message);
      }
    }
  })();
}

// 所有文件操作強制通過身分驗證
router.use(requireAuth);

/**
 * @route POST /api/documents/upload
 * @desc 上傳並持久化保存講義檔案 (支援自動背景觸發解析)
 */
router.post('/upload', handleSingleUpload, async (req, res, next) => {
  try {
    if (req.file && req.file.originalname) {
      req.file.originalname = sanitizeFilename(req.file.originalname);
    }
    const courseId = req.body.courseId || null;
    const tags = req.body.tags || [];
    const docCategory = req.body.docCategory;
    const document = await uploadDocument({
      userId: req.user.id,
      file: req.file,
      courseId,
      tags,
      docCategory,
    });

    // 非同步自動觸發背景解析 (不阻塞 HTTP 回應；測試環境下避免懸掛未等待之非同步連線)
    if (config.env !== 'test') {
      const groqApiKey = req.headers['x-groq-api-key'] || req.body?.groqApiKey || req.body?.apiKey || null;
      await query(
        `UPDATE documents SET status = 'processing', updated_at = NOW() WHERE id = $1;`,
        [document.id]
      ).catch(() => {});
      document.status = 'processing';
      launchBackgroundParse(document.id, { apiKey: groqApiKey });
    }

    return successResponse(res, document, 201, '檔案上傳成功，已持久化保存');
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
  } finally {
    // 確保刪除 Multer 暫存於 os.tmpdir() 的原始上傳檔，避免佔用伺服器硬碟空間
    if (req.file?.path) {
      await fs.promises.unlink(req.file.path).catch(() => {});
    }
  }
});

/**
 * @route POST /api/documents/:id/process
 * @desc 手動觸發文件解析與 Chunking
 */
router.post('/:id/process', async (req, res, next) => {
  try {
    // 驗證使用者所有權
    await getDocumentById({
      id: req.params.id,
      userId: req.user.id,
    });

    const result = await processDocument(req.params.id, {
      apiKey: req.headers['x-groq-api-key'] || req.body?.apiKey || null,
    });
    return successResponse(res, result, 200, '文件解析與分塊完成');
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
  }
});

/**
 * @route POST /api/documents/:id/reparse
 * @desc 清除舊切片並重新於背景解析指定文件（支援傳入 x-groq-api-key）
 */
router.post('/:id/reparse', async (req, res, next) => {
  try {
    const doc = await getDocumentById({
      id: req.params.id,
      userId: req.user.id,
    });

    let hasDiskFile = false;
    try {
      const fullPath = storageAdapter.resolveSafePath(doc.storage_path);
      hasDiskFile = Boolean(doc.storage_path && fs.existsSync(fullPath));
    } catch {
      hasDiskFile = false;
    }

    let hasBinary = Boolean(doc?.hasBinary || doc?.has_binary || doc?.storage_key);
    if (!hasDiskFile && !hasBinary) {
      const binRes = await query(
        `SELECT (file_data IS NOT NULL OR storage_key IS NOT NULL) AS has_binary
         FROM documents WHERE id = $1 AND user_id = $2;`,
        [doc.id, req.user.id]
      );
      hasBinary = Boolean(binRes.rows[0]?.has_binary);
    }

    if (!hasDiskFile && !hasBinary) {
      return errorResponse(
        res,
        'FILE_EXPIRED',
        '伺服器重啟後原檔已釋放，請重新上傳',
        404
      );
    }

    await query('DELETE FROM document_chunks WHERE document_id = $1 AND user_id = $2;', [doc.id, req.user.id]);
    await query(
      `UPDATE documents
       SET status = 'processing', error_message = NULL, processing_progress = 0, updated_at = NOW()
       WHERE id = $1 AND user_id = $2;`,
      [doc.id, req.user.id]
    );

    const groqApiKey = req.headers['x-groq-api-key'] || req.body?.groqApiKey || req.body?.apiKey || null;
    if (config.env !== 'test') {
      launchBackgroundParse(doc.id, { apiKey: groqApiKey });
    }

    return successResponse(res, { id: doc.id, status: 'processing' }, 200, '已啟動重新解析');
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
  }
});

/**
 * @route GET /api/documents
 * @desc 取得目前登入使用者之文件清單
 */
router.get('/', async (req, res, next) => {
  try {
    const { courseId, tag, keyword, status, fileType, sortBy, sortOrder, page, limit } = req.query;
    const result = await listDocuments({
      userId: req.user.id,
      courseId,
      tag,
      keyword,
      status,
      fileType,
      sortBy,
      sortOrder,
      page,
      limit,
    });
    return successResponse(res, result, 200);
  } catch (err) {
    next(err);
  }
});

/**
 * @route PATCH /api/documents/:id
 * @desc 更新文件所屬課程與標籤
 */
router.patch('/:id', async (req, res, next) => {
  try {
    const { courseId, tags, docCategory } = req.body;
    const updated = await updateDocumentMetadata({
      id: req.params.id,
      userId: req.user.id,
      courseId,
      tags,
      docCategory,
    });
    return successResponse(res, updated, 200, '講義分類與標籤已更新');
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
  }
});

/**
 * @route GET /api/documents/storage/usage
 * @desc 監控 Render PostgreSQL 1GB 容量與使用者原始檔佔用空間
 */
router.get('/storage/usage', async (req, res, next) => {
  try {
    const usage = await getDatabaseStorageUsage(req.user.id);
    return successResponse(res, usage, 200);
  } catch (err) {
    next(err);
  }
});

/**
 * @route POST /api/documents/:id/release-binary
 * @desc 釋放單筆講義原始二進位檔 (保留純文字切片與 AI 問答索引)
 */
router.post('/:id/release-binary', async (req, res, next) => {
  try {
    const result = await releaseDocumentBinary({
      id: req.params.id,
      userId: req.user.id,
    });
    return successResponse(res, result, 200, '已釋放原始檔案空間，純文字切片與 AI 問答功能完整保留');
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
  }
});

/**
 * @route GET /api/documents/:id/chunks
 * @desc 取得單一文件的文字切片與影片時間軸逐字稿
 */
router.get('/:id/chunks', async (req, res, next) => {
  try {
    const chunks = await getDocumentChunks({
      id: req.params.id,
      userId: req.user.id,
    });
    return successResponse(res, { items: chunks }, 200);
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
  }
});

/**
 * @route GET /api/documents/:id
 * @desc 取得單一文件詳細資訊
 */
router.get('/:id', async (req, res, next) => {
  try {
    const document = await getDocumentById({
      id: req.params.id,
      userId: req.user.id,
    });
    return successResponse(res, document, 200);
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
  }
});

/**
 * @route GET /api/documents/storage/usage
 * @desc 監控 Render PostgreSQL 1GB 容量與使用者原始檔佔用空間
 */
router.get('/storage/usage', async (req, res, next) => {
  try {
    const usage = await getDatabaseStorageUsage(req.user.id);
    return successResponse(res, usage, 200);
  } catch (err) {
    next(err);
  }
});

/**
 * @route POST /api/documents/:id/release-binary
 * @desc 釋放單筆講義原始二進位檔 (保留純文字切片與 AI 問答索引)
 */
router.post('/:id/release-binary', async (req, res, next) => {
  try {
    const result = await releaseDocumentBinary({
      id: req.params.id,
      userId: req.user.id,
    });
    return successResponse(res, result, 200, '已釋放原始檔案空間，純文字切片與 AI 問答功能完整保留');
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
  }
});

/**
 * @route GET /api/documents/:id/chunks
 * @desc 取得單一文件的文字切片與影片時間軸逐字稿
 */
router.get('/:id/chunks', async (req, res, next) => {
  try {
    const chunks = await getDocumentChunks({
      id: req.params.id,
      userId: req.user.id,
    });
    return successResponse(res, { items: chunks }, 200);
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
  }
});

/**
 * @route GET /api/documents/:id/download
 * @desc 原始檔案安全串流下載 (優先磁碟，無則讀取 PostgreSQL BYTEA)
 */
router.get('/:id/download', async (req, res, next) => {
  try {
    const doc = await getDocumentById({
      id: req.params.id,
      userId: req.user.id,
    });

    const resolved = await resolveFileForResponse(doc, req.user.id);
    return sendResolvedWithRange(req, res, { doc, resolved, disposition: 'attachment' });
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
  }
});

/**
 * @route GET /api/documents/storage/usage
 * @desc 監控 Render PostgreSQL 1GB 容量與使用者原始檔佔用空間
 */
router.get('/storage/usage', async (req, res, next) => {
  try {
    const usage = await getDatabaseStorageUsage(req.user.id);
    return successResponse(res, usage, 200);
  } catch (err) {
    next(err);
  }
});

/**
 * @route POST /api/documents/:id/release-binary
 * @desc 釋放單筆講義原始二進位檔 (保留純文字切片與 AI 問答索引)
 */
router.post('/:id/release-binary', async (req, res, next) => {
  try {
    const result = await releaseDocumentBinary({
      id: req.params.id,
      userId: req.user.id,
    });
    return successResponse(res, result, 200, '已釋放原始檔案空間，純文字切片與 AI 問答功能完整保留');
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
  }
});

/**
 * @route GET /api/documents/:id/chunks
 * @desc 取得單一文件的文字切片與影片時間軸逐字稿
 */
router.get('/:id/chunks', async (req, res, next) => {
  try {
    const chunks = await getDocumentChunks({
      id: req.params.id,
      userId: req.user.id,
    });
    return successResponse(res, { items: chunks }, 200);
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
  }
});

/**
 * @route GET /api/documents/:id/preview | /stream | /file
 * @desc 原始檔案在線預覽 / HTTP Range 影音串流 (優先磁碟，無則從 S3 或 PG document_blobs 還原)
 */
async function handlePreviewOrStream(req, res, next) {
  try {
    const doc = await getDocumentById({
      id: req.params.id,
      userId: req.user.id,
    });

    // Office 格式 (PPTX/DOCX) 瀏覽器無法原生預覽：轉為 HTML 閱覽頁
    if (HTML_PREVIEW_EXTENSIONS.includes((doc.file_extension || '').toLowerCase())) {
      const safePath = storageAdapter.resolveSafePath(doc.storage_path);
      let buffer;
      if (fs.existsSync(safePath)) {
        buffer = await fs.promises.readFile(safePath);
      } else {
        const bin = await getDocumentBinary({ id: doc.id, userId: req.user.id });
        if (!bin.fileData) {
          return errorResponse(res, 'FILE_EXPIRED', '此舊檔案已失效，請重新上傳', 404);
        }
        buffer = bin.fileData;
      }
      const html = await renderHtmlPreview(doc.file_extension.toLowerCase(), buffer, doc.original_filename);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox");
      return res.send(html);
    }

    const isStreamRoute = req.path.endsWith('/stream') || req.path.endsWith('/file');
    const resolved = await resolveFileForResponse(doc, req.user.id, { skipDbBinary: isStreamRoute });
    return sendResolvedWithRange(req, res, { doc, resolved, disposition: 'inline' });
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
  }
}

router.get('/:id/preview', handlePreviewOrStream);
router.get('/:id/stream', handlePreviewOrStream);
router.get('/:id/file', handlePreviewOrStream);

/**
 * @route POST /api/documents/:id/rebind
 * @desc 重新綁定遺失的原檔（不重跑 OCR/逐字稿）
 */
router.post('/:id/rebind', handleSingleUpload, async (req, res, next) => {
  try {
    if (req.file && req.file.originalname) {
      req.file.originalname = sanitizeFilename(req.file.originalname);
    }
    const updated = await rebindDocumentFile({
      id: req.params.id,
      userId: req.user.id,
      file: req.file,
    });
    return successResponse(res, updated, 200, '原檔已重新綁定並恢復播放');
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
  } finally {
    if (req.file?.path) {
      fs.promises.unlink(req.file.path).catch(() => {});
    }
  }
});

/**
 * @route DELETE /api/documents/:id
 * @desc 刪除文件記錄與實體檔案
 */
router.delete('/:id', async (req, res, next) => {
  try {
    await deleteDocument({
      id: req.params.id,
      userId: req.user.id,
    });
    return successResponse(res, { id: req.params.id }, 200, '文件與實體檔案已成功刪除');
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
  }
});

export default router;
