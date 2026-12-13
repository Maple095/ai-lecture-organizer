import { Router } from 'express';
import { query } from '../db/index.js';
import { successResponse, errorResponse } from '../utils/response.js';

const router = Router();

/**
 * @route GET /api/health
 * @desc 系統健康檢查端點 (校驗資料庫連線池與核心服務)
 */
router.get('/', async (req, res) => {
  try {
    const startTime = Date.now();
    const dbRes = await query('SELECT 1 AS healthy, NOW() AS server_time');
    const dbLatency = Date.now() - startTime;

    // ★ 安全修正：對外只回傳必要的狀態，不公開環境名稱、資料庫時間與錯誤細節
    return successResponse(res, {
      status: 'healthy',
      database: dbRes.rows[0].healthy === 1 ? 'connected' : 'degraded',
      latencyMs: dbLatency,
    }, 200, 'System is healthy');
  } catch (err) {
    console.error(`[Health Check] Database connection failed: ${err.message}`);
    return errorResponse(
      res,
      'HEALTH_CHECK_FAILED',
      'Database connection failed',
      503
    );
  }
});

export default router;
