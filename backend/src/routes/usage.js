import { Router } from 'express';
import { requireAuth } from '../middlewares/auth.js';
import { successResponse } from '../utils/response.js';
import { getUsageSummary } from '../services/usageService.js';

const router = Router();
router.use(requireAuth);

/** @route GET /api/usage  使用量儀表板：儲存空間、AI 呼叫次數、每日配額 */
router.get('/', async (req, res, next) => {
  try {
    return successResponse(res, await getUsageSummary(req.user.id), 200);
  } catch (err) {
    next(err);
  }
});

export default router;
