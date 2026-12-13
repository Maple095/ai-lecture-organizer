import { Router } from 'express';
import { requireAuth } from '../middlewares/auth.js';
import { successResponse, errorResponse } from '../utils/response.js';
import { addCards, listDueCards, listCards, reviewCard, deleteCard, getReviewStats } from '../services/srsService.js';

const router = Router();
router.use(requireAuth);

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

/** @route POST /api/reviews/cards  加入記憶卡或錯題到複習排程 */
router.post('/cards', handle(async (req, res) => {
  const { cards, courseId, documentId } = req.body || {};
  const result = await addCards({ userId: req.user.id, cards, courseId, documentId });
  return successResponse(res, result, 201, `已加入 ${result.added} 張卡片到複習排程`);
}));

/** @route GET /api/reviews/cards  全部卡片 */
router.get('/cards', handle(async (req, res) => {
  const items = await listCards({ userId: req.user.id, courseId: req.query.courseId || null });
  return successResponse(res, { items }, 200);
}));

/** @route GET /api/reviews/due  今天到期的卡片 */
router.get('/due', handle(async (req, res) => {
  const items = await listDueCards({ userId: req.user.id, courseId: req.query.courseId || null, limit: req.query.limit });
  return successResponse(res, { items }, 200);
}));

/** @route POST /api/reviews/cards/:id/review  送出複習結果 { grade: 0~5 } */
router.post('/cards/:id/review', handle(async (req, res) => {
  const card = await reviewCard({ userId: req.user.id, cardId: req.params.id, grade: req.body?.grade });
  return successResponse(res, card, 200);
}));

/** @route DELETE /api/reviews/cards/:id */
router.delete('/cards/:id', handle(async (req, res) => {
  return successResponse(res, await deleteCard({ userId: req.user.id, cardId: req.params.id }), 200);
}));

/** @route GET /api/reviews/stats  複習統計 */
router.get('/stats', handle(async (req, res) => {
  return successResponse(res, await getReviewStats({ userId: req.user.id }), 200);
}));

export default router;
