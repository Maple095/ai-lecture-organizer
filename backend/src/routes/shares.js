import { Router } from 'express';
import { requireAuth } from '../middlewares/auth.js';
import { successResponse, errorResponse } from '../utils/response.js';
import {
  createShare,
  listShares,
  revokeShare,
  getSharedCourse,
  getSharedDocument,
  getSharedDocumentChunks,
} from '../services/shareService.js';
import { resolveFileForResponse, redirectToSignedUrl } from '../services/fileDelivery.js';

function handle(fn) {
  return async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (err) {
      if (err.status) return errorResponse(res, err.code, err.message, err.status);
      next(err);
    }
  };
}

/** 擁有者管理分享連結：掛在 /api/courses/:courseId/shares */
export const courseSharesRouter = Router({ mergeParams: true });
courseSharesRouter.use(requireAuth);

courseSharesRouter.post('/', handle(async (req, res) => {
  const share = await createShare({
    userId: req.user.id,
    courseId: req.params.courseId,
    expiresInDays: req.body?.expiresInDays ?? null,
    allowDownload: req.body?.allowDownload,
  });
  return successResponse(res, { ...share, path: `/share/${share.token}` }, 201, '已建立唯讀分享連結');
}));

courseSharesRouter.get('/', handle(async (req, res) => {
  const items = await listShares({ userId: req.user.id, courseId: req.params.courseId });
  return successResponse(res, { items }, 200);
}));

courseSharesRouter.delete('/:shareId', handle(async (req, res) => {
  const share = await revokeShare({ userId: req.user.id, courseId: req.params.courseId, shareId: req.params.shareId });
  return successResponse(res, share, 200, '已撤銷分享連結');
}));

/** 公開唯讀存取：掛在 /api/public/shares（不需登入） */
export const publicSharesRouter = Router();

publicSharesRouter.use((req, res, next) => {
  // 分享內容不讓搜尋引擎收錄、不被快取
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

publicSharesRouter.get('/:token', handle(async (req, res) => {
  return successResponse(res, await getSharedCourse(req.params.token), 200);
}));

publicSharesRouter.get('/:token/documents/:docId/chunks', handle(async (req, res) => {
  return successResponse(res, await getSharedDocumentChunks(req.params.token, req.params.docId), 200);
}));

// 只有這些格式可以在瀏覽器內直接開啟；其他格式（含可能夾帶腳本的檔案）一律強制下載
const INLINE_SAFE = /^(application\/pdf|image\/(png|jpeg|webp)|video\/|audio\/)/i;

publicSharesRouter.get('/:token/documents/:docId/file', handle(async (req, res) => {
  const { share, doc } = await getSharedDocument(req.params.token, req.params.docId);
  if (!share.allow_download) {
    return errorResponse(res, 'DOWNLOAD_DISABLED', '分享者未開放下載原檔', 403);
  }
  const wantsInline = req.query.disposition === 'inline' && INLINE_SAFE.test(doc.mime_type || '');
  const disposition = wantsInline ? 'inline' : 'attachment';

  if (await redirectToSignedUrl(res, doc, disposition)) return;

  const resolved = await resolveFileForResponse(doc, doc.user_id);
  const encoded = encodeURIComponent(doc.original_filename);
  res.setHeader('Content-Type', resolved.mimeType || doc.mime_type || 'application/octet-stream');
  res.setHeader('Content-Disposition', `${disposition}; filename="${encoded}"; filename*=UTF-8''${encoded}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const length = resolved.fileSize ?? doc.file_size;
  if (length) res.setHeader('Content-Length', length);
  if (resolved.stream) return resolved.stream.pipe(res);
  return res.send(resolved.buffer);
}));
