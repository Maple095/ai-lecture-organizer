import { Router } from 'express';
import fs from 'fs';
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
  MAX_FILE_SIZE_BYTES
} from '../services/documentService.js';
import { processDocument } from '../services/pipelineService.js';
import { importYoutubeVideo } from '../services/videoService.js';
import { storageAdapter } from '../storage/index.js';
import { successResponse, errorResponse } from '../utils/response.js';
import { config } from '../config/index.js';

const router = Router();

// 設定記憶體上傳緩衝區 (10MB 上限，防止 Render 512MB RAM 溢位)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
  }
});

function handleSingleUpload(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (err) {
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        return errorResponse(res, 'FILE_TOO_LARGE', '檔案大小不可超過 10MB', 400);
      }
      return errorResponse(res, err.code || 'UPLOAD_ERROR', err.message || '檔案上傳失敗', 400);
    }
    next();
  });
}

/**
 * 雙層檔案讀取：優先讀取本機磁碟串流，若不存在則回退查詢 PostgreSQL BYTEA
 */
async function resolveFileForResponse(doc, userId) {
  try {
    const stream = storageAdapter.getFileStream(doc.storage_path);
    return { stream, buffer: null };
  } catch {
    const bin = await getDocumentBinary({ id: doc.id, userId });
    if (bin.fileData) {
      return {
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
    const document = await uploadDocument({
      userId: req.user.id,
      file: req.file,
      courseId,
      tags,
    });

    // 非同步自動觸發背景解析 (不阻塞 HTTP 回應；測試環境下避免懸掛未等待之非同步連線)
    if (config.env !== 'test') {
      processDocument(document.id).catch(err => {
        console.warn(`[Background Parse Notice] Doc ${document.id}: ${err.message}`);
      });
    }

    return successResponse(res, document, 201, '檔案上傳成功，已持久化保存');
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
  }
});

/**
 * @route POST /api/documents/video-url
 * @desc 匯入 YouTube 影片連結並擷取字幕建立時間戳記索引 (必須排在 /:id 路由之前)
 */
router.post('/video-url', async (req, res, next) => {
  try {
    const { url, courseId, tags } = req.body || {};
    const result = await importYoutubeVideo({
      userId: req.user.id,
      url,
      courseId: courseId || null,
      tags: tags || [],
    });
    return successResponse(res, result, 201, 'YouTube 影片字幕擷取與索引建立完成');
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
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

    const result = await processDocument(req.params.id);
    return successResponse(res, result, 200, '文件解析與分塊完成');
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
    const { courseId, tags } = req.body;
    const updated = await updateDocumentMetadata({
      id: req.params.id,
      userId: req.user.id,
      courseId,
      tags,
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
    const encodedFilename = encodeURIComponent(doc.original_filename);
    res.setHeader('Content-Type', resolved.mimeType || doc.mime_type || 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${encodedFilename}"; filename*=UTF-8''${encodedFilename}`
    );
    res.setHeader('ETag', `"${doc.checksum_sha256}"`);
    res.setHeader('Content-Length', resolved.fileSize ?? doc.file_size);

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

    const resolved = await resolveFileForResponse(doc, req.user.id);
    const encodedFilename = encodeURIComponent(doc.original_filename);
    res.setHeader('Content-Type', resolved.mimeType || doc.mime_type || 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${encodedFilename}"; filename*=UTF-8''${encodedFilename}`
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('ETag', `"${doc.checksum_sha256}"`);
    res.setHeader('Content-Length', resolved.fileSize ?? doc.file_size);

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
