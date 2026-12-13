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
  fixFilenameEncoding,
  sanitizeFilename,
  MAX_MEDIA_FILE_SIZE_BYTES
} from '../services/documentService.js';
import { processDocument } from '../services/pipelineService.js';
import { enqueueDocumentProcessing, getLatestJobForDocument } from '../jobs/jobQueue.js';
import { query } from '../db/index.js';
import { storageAdapter } from '../storage/index.js';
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

function fileExpiredError() {
  const err = new Error('此舊檔案已失效，請重新上傳');
  err.code = 'FILE_EXPIRED';
  err.status = 404;
  return err;
}

/**
 * 雙層檔案讀取：優先讀取儲存層（本機磁碟或 S3/R2）串流，若不存在則回退查詢 PostgreSQL BYTEA
 */
async function resolveFileForResponse(doc, userId) {
  const opened = await storageAdapter.openStream(doc.storage_path);
  if (opened) {
    return { stream: opened.stream, buffer: null, fileSize: opened.size };
  }
  const bin = await getDocumentBinary({ id: doc.id, userId });
  if (bin.fileData) {
    return {
      stream: null,
      buffer: bin.fileData,
      mimeType: bin.mimeType || doc.mime_type,
      fileSize: bin.fileSize ?? bin.fileData.length,
    };
  }
  throw fileExpiredError();
}

/** 讀取整個檔案到記憶體（Office 轉 HTML 預覽用），同樣有 BYTEA 備援 */
async function loadFileBuffer(doc, userId) {
  const buffer = await storageAdapter.readFile(doc.storage_path);
  if (buffer) return buffer;
  const bin = await getDocumentBinary({ id: doc.id, userId });
  if (bin.fileData) return bin.fileData;
  throw fileExpiredError();
}

/**
 * 物件儲存模式下，直接把瀏覽器導向短效簽章網址：
 * 檔案流量不經過 Render 伺服器，影片也能用 S3 原生的 Range 請求快轉。
 */
async function redirectToSignedUrl(res, doc, disposition) {
  if (storageAdapter.kind !== 's3' || !doc.storage_path) return false;
  if (!(await storageAdapter.exists(doc.storage_path))) return false;
  const url = await storageAdapter.getSignedUrl(doc.storage_path, {
    filename: doc.original_filename,
    disposition,
    mimeType: doc.mime_type,
  });
  res.setHeader('Cache-Control', 'no-store');
  res.redirect(302, url);
  return true;
}

function isMediaDoc(doc) {
  const mime = (doc.mime_type || '').toLowerCase();
  return mime.startsWith('video/') || mime.startsWith('audio/');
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

    // 排入背景工作佇列解析（不阻塞 HTTP 回應；伺服器重啟後佇列仍在，可自動接續）
    if (!document.is_notebook_asset) {
      const groqApiKey = req.headers['x-groq-api-key'] || req.body?.groqApiKey || req.body?.apiKey || null;
      await enqueueDocumentProcessing({ documentId: document.id, userId: req.user.id, apiKey: groqApiKey });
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
      hasDiskFile = Boolean(doc.storage_path) && (await storageAdapter.exists(doc.storage_path));
    } catch {
      hasDiskFile = false;
    }

    let hasBinary = Boolean(doc?.hasBinary || doc?.has_binary);
    if (!hasDiskFile && !hasBinary) {
      const binRes = await query(
        'SELECT (file_data IS NOT NULL) AS has_binary FROM documents WHERE id = $1 AND user_id = $2;',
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
    await enqueueDocumentProcessing({ documentId: doc.id, userId: req.user.id, apiKey: groqApiKey });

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
 * @route GET /api/documents/:id/job
 * @desc 查詢文件最新一筆背景解析工作（排隊中／執行中／重試次數）
 */
router.get('/:id/job', async (req, res, next) => {
  try {
    await getDocumentById({ id: req.params.id, userId: req.user.id });
    const job = await getLatestJobForDocument(req.params.id, req.user.id);
    return successResponse(res, job, 200);
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
  }
});

/**
 * @route GET /api/documents/:id/signed-url
 * @desc 取得短效（預設 5 分鐘）簽章下載網址；僅物件儲存模式（STORAGE_DRIVER=s3）提供
 */
router.get('/:id/signed-url', async (req, res, next) => {
  try {
    const doc = await getDocumentById({ id: req.params.id, userId: req.user.id });
    if (storageAdapter.kind !== 's3') {
      return errorResponse(res, 'NOT_SUPPORTED', '目前的儲存模式不支援簽章網址', 400);
    }
    if (!(await storageAdapter.exists(doc.storage_path))) {
      return errorResponse(res, 'FILE_EXPIRED', '此舊檔案已失效，請重新上傳', 404);
    }
    const disposition = req.query.disposition === 'inline' ? 'inline' : 'attachment';
    const url = await storageAdapter.getSignedUrl(doc.storage_path, {
      filename: doc.original_filename,
      disposition,
      mimeType: doc.mime_type,
    });
    return successResponse(res, { url, expiresIn: storageAdapter.signedUrlTtlSeconds }, 200);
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

    if (await redirectToSignedUrl(res, doc, 'attachment')) return;

    const resolved = await resolveFileForResponse(doc, req.user.id);
    const encodedFilename = encodeURIComponent(doc.original_filename);
    res.setHeader('Content-Type', resolved.mimeType || doc.mime_type || 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${encodedFilename}"; filename*=UTF-8''${encodedFilename}`
    );
    res.setHeader('ETag', `"${doc.checksum_sha256}"`);
    const contentLength = resolved.fileSize ?? doc.file_size;
    if (contentLength) res.setHeader('Content-Length', contentLength);

    if (resolved.stream) {
      return resolved.stream.pipe(res);
    }
    return res.send(resolved.buffer);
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
 * @route GET /api/documents/:id/preview
 * @desc 原始檔案在線預覽/閱覽 (優先磁碟，無則讀取 PostgreSQL BYTEA)
 */
router.get('/:id/preview', async (req, res, next) => {
  try {
    const doc = await getDocumentById({
      id: req.params.id,
      userId: req.user.id,
    });

    // Office 格式 (PPTX/DOCX) 瀏覽器無法原生預覽：轉為 HTML 閱覽頁
    if (HTML_PREVIEW_EXTENSIONS.includes((doc.file_extension || '').toLowerCase())) {
      const buffer = await loadFileBuffer(doc, req.user.id);
      const html = await renderHtmlPreview(doc.file_extension.toLowerCase(), buffer, doc.original_filename);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox");
      return res.send(html);
    }

    // 影音檔走簽章網址（支援 Range 快轉）；PDF/圖片仍由後端代理，避免前端 pdf.js 遇到跨網域 CORS
    if (isMediaDoc(doc) && (await redirectToSignedUrl(res, doc, 'inline'))) return;

    const resolved = await resolveFileForResponse(doc, req.user.id);
    const encodedFilename = encodeURIComponent(doc.original_filename);
    res.setHeader('Content-Type', resolved.mimeType || doc.mime_type || 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${encodedFilename}"; filename*=UTF-8''${encodedFilename}`
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('ETag', `"${doc.checksum_sha256}"`);
    const contentLength = resolved.fileSize ?? doc.file_size;
    if (contentLength) res.setHeader('Content-Length', contentLength);

    if (resolved.stream) {
      return resolved.stream.pipe(res);
    }
    return res.send(resolved.buffer);
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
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
