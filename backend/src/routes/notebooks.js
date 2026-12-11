import { Router } from 'express';
import { requireAuth } from '../middlewares/auth.js';
import {
  listNotebooks,
  createNotebook,
  updateNotebook,
  deleteNotebook,
  listNotebookPages,
  createNotebookPage,
  updateNotebookPage,
  deleteNotebookPage,
  importDocumentToNotebook,
} from '../services/notebookService.js';
import { successResponse, errorResponse } from '../utils/response.js';

const router = Router();
router.use(requireAuth);

function handleNotebookError(res, err, next) {
  if (err.status) {
    return errorResponse(res, err.code, err.message, err.status);
  }
  return next(err);
}

router.get('/', async (req, res, next) => {
  try {
    const items = await listNotebooks({
      userId: req.user.id,
      courseId: req.query.courseId || null,
    });
    return successResponse(res, { items }, 200);
  } catch (err) {
    return handleNotebookError(res, err, next);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const { title, courseId, coverColor, paperTemplate } = req.body || {};
    const notebook = await createNotebook({
      userId: req.user.id,
      courseId,
      title,
      coverColor,
      paperTemplate,
    });
    return successResponse(res, notebook, 201, '已建立筆記本');
  } catch (err) {
    return handleNotebookError(res, err, next);
  }
});

// 頁面更新與刪除路由置於 /:id 之前，避免路由衝突
router.put('/pages/:pageId', async (req, res, next) => {
  try {
    const {
      paperTemplate,
      strokesJson,
      textBlocksJson,
      backgroundDocId,
      backgroundPageNumber,
      backgroundImageUrl,
    } = req.body || {};
    const updated = await updateNotebookPage({
      pageId: req.params.pageId,
      userId: req.user.id,
      paperTemplate,
      strokesJson,
      textBlocksJson,
      backgroundDocId,
      backgroundPageNumber,
      backgroundImageUrl,
    });
    return successResponse(res, updated, 200);
  } catch (err) {
    return handleNotebookError(res, err, next);
  }
});

router.delete('/pages/:pageId', async (req, res, next) => {
  try {
    const result = await deleteNotebookPage({
      pageId: req.params.pageId,
      userId: req.user.id,
    });
    return successResponse(res, result, 200, '已刪除頁面');
  } catch (err) {
    return handleNotebookError(res, err, next);
  }
});

router.patch('/:id', async (req, res, next) => {
  try {
    const { title, courseId, coverColor, paperTemplate } = req.body || {};
    const updated = await updateNotebook({
      id: req.params.id,
      userId: req.user.id,
      title,
      courseId,
      coverColor,
      paperTemplate,
    });
    return successResponse(res, updated, 200);
  } catch (err) {
    return handleNotebookError(res, err, next);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const result = await deleteNotebook({
      id: req.params.id,
      userId: req.user.id,
    });
    return successResponse(res, result, 200, '已刪除筆記本');
  } catch (err) {
    return handleNotebookError(res, err, next);
  }
});

router.get('/:id/pages', async (req, res, next) => {
  try {
    const result = await listNotebookPages({
      notebookId: req.params.id,
      userId: req.user.id,
    });
    return successResponse(res, result, 200);
  } catch (err) {
    return handleNotebookError(res, err, next);
  }
});

router.post('/:id/pages', async (req, res, next) => {
  try {
    const { paperTemplate } = req.body || {};
    const page = await createNotebookPage({
      notebookId: req.params.id,
      userId: req.user.id,
      paperTemplate,
    });
    return successResponse(res, page, 201, '已新增頁面');
  } catch (err) {
    return handleNotebookError(res, err, next);
  }
});

router.post('/:id/import-document', async (req, res, next) => {
  try {
    const { documentId, pageNumbers, insertMode, targetPageId } = req.body || {};
    const result = await importDocumentToNotebook({
      notebookId: req.params.id,
      userId: req.user.id,
      documentId,
      pageNumbers,
      insertMode: insertMode || 'pages',
      targetPageId: targetPageId || null,
    });
    return successResponse(res, result, 201, '講義已匯入筆記本');
  } catch (err) {
    return handleNotebookError(res, err, next);
  }
});

export default router;
