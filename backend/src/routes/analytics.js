import { Router } from 'express';
import { requireAuth } from '../middlewares/auth.js';
import {
  analyzeExamHeatmap,
  getCourseHeatmap,
  getDocumentHeatmap,
  predictExamQuestions,
} from '../services/heatmapService.js';
import {
  buildConceptGraph,
  getConceptGraph,
} from '../services/graphService.js';
import {
  generateCheatSheet,
  getCheatSheet,
  saveCheatSheet,
} from '../services/cheatSheetService.js';
import { successResponse, errorResponse } from '../utils/response.js';

const router = Router();

function handleAnalyticsError(res, err, next) {
  if (err.status) {
    return errorResponse(res, err.code, err.message, err.status);
  }
  if (err.message && err.message.startsWith('MISSING_API_KEY')) {
    return errorResponse(
      res,
      'MISSING_API_KEY',
      '尚未設定 AI API Key。請於上方「AI 設定」面板填入您的 API Key，或在伺服器設定 OPENAI_API_KEY 環境變數。',
      400
    );
  }
  return next(err);
}

// 所有分析端點強制通過身分驗證（多租戶 user_id 隔離）
router.use(requireAuth);

/**
 * @route POST /api/analytics/heatmap
 * @desc 觸發考古題與講義切片熱力圖掃描（支援 body 或 query 傳入 courseId）
 */
router.post('/heatmap', async (req, res, next) => {
  try {
    const courseId = req.body?.courseId || req.query?.courseId || null;
    const result = await analyzeExamHeatmap({
      userId: req.user.id,
      courseId,
    });
    return successResponse(res, result, 200, '考點熱力圖分析完成');
  } catch (err) {
    return handleAnalyticsError(res, err, next);
  }
});

/**
 * @route GET /api/analytics/heatmap
 * @desc 讀取課程或全域現有的考古題考點熱力圖結果
 */
router.get('/heatmap', async (req, res, next) => {
  try {
    const result = await getCourseHeatmap({
      userId: req.user.id,
      courseId: req.query?.courseId || null,
    });
    return successResponse(res, result, 200);
  } catch (err) {
    return handleAnalyticsError(res, err, next);
  }
});

/**
 * @route POST /api/analytics/heatmap/analyze
 * @desc 比對考古題與講義切片，更新命中熱力圖並回傳高頻考點與覆蓋率統計
 */
router.post('/heatmap/analyze', async (req, res, next) => {
  try {
    const { courseId } = req.body || {};
    const result = await analyzeExamHeatmap({
      userId: req.user.id,
      courseId: courseId || null,
    });
    return successResponse(res, result, 200, '考點熱力圖分析完成');
  } catch (err) {
    return handleAnalyticsError(res, err, next);
  }
});

/**
 * @route GET /api/analytics/heatmap/document/:documentId
 * @desc 取得單一講義的所有切片與考古題命中熱力圖資料
 */
router.get('/heatmap/document/:documentId', async (req, res, next) => {
  try {
    const result = await getDocumentHeatmap({
      userId: req.user.id,
      documentId: req.params.documentId,
    });
    return successResponse(res, result, 200);
  } catch (err) {
    return handleAnalyticsError(res, err, next);
  }
});

/**
 * @route POST /api/analytics/heatmap/predict
 * @desc 依據冷門未考重點段落預測 3~5 題高機率新考題
 */
router.post('/heatmap/predict', async (req, res, next) => {
  try {
    const { courseId, apiKey, baseUrl, model } = req.body || {};
    const result = await predictExamQuestions({
      userId: req.user.id,
      courseId: courseId || null,
      apiKey,
      baseUrl,
      model,
    });
    return successResponse(res, result, 200);
  } catch (err) {
    return handleAnalyticsError(res, err, next);
  }
});

/**
 * @route POST /api/analytics/graph/build
 * @desc 跨課程／跨講義抽取核心概念節點與關聯邊並存入 concept_graphs
 */
router.post('/graph/build', async (req, res, next) => {
  try {
    const { courseId, documentIds, apiKey, baseUrl, model } = req.body || {};
    const result = await buildConceptGraph({
      userId: req.user.id,
      courseId: courseId || null,
      documentIds: documentIds || null,
      apiKey,
      baseUrl,
      model,
    });
    return successResponse(res, result, 200, '知識關聯圖譜建置完成');
  } catch (err) {
    return handleAnalyticsError(res, err, next);
  }
});

/**
 * @route GET /api/analytics/graph
 * @desc 讀取使用者已儲存的最新知識關聯圖譜（支援 ?courseId= 篩選）
 */
router.get('/graph', async (req, res, next) => {
  try {
    const result = await getConceptGraph({
      userId: req.user.id,
      courseId: req.query.courseId || null,
    });
    return successResponse(res, result, 200);
  } catch (err) {
    return handleAnalyticsError(res, err, next);
  }
});

/**
 * @route POST /api/analytics/cheatsheet/generate
 * @desc 生成結構化 A4 考前大抄（支援重點模式、考點加權與單頁濃縮）
 */
router.post('/cheatsheet/generate', async (req, res, next) => {
  try {
    const {
      courseId,
      documentIds,
      focusMode,
      prioritizeExamHits,
      condenseToOnePage,
      apiKey,
      baseUrl,
      model,
    } = req.body || {};

    const result = await generateCheatSheet({
      userId: req.user.id,
      courseId: courseId || null,
      documentIds: documentIds || null,
      focusMode: focusMode || 'comprehensive',
      prioritizeExamHits: prioritizeExamHits !== false,
      condenseToOnePage: Boolean(condenseToOnePage),
      apiKey,
      baseUrl,
      model,
    });
    return successResponse(res, result, 200, '考前大抄生成完成');
  } catch (err) {
    return handleAnalyticsError(res, err, next);
  }
});

/**
 * @route GET /api/analytics/cheatsheet
 * @desc 讀取使用者已儲存的最新考前大抄
 */
router.get('/cheatsheet', async (req, res, next) => {
  try {
    const result = await getCheatSheet({
      userId: req.user.id,
      courseId: req.query.courseId || null,
    });
    return successResponse(res, result, 200);
  } catch (err) {
    return handleAnalyticsError(res, err, next);
  }
});

/**
 * @route POST /api/analytics/cheatsheet/save
 * @desc 儲存使用者編輯或精簡後的考前大抄
 */
router.post('/cheatsheet/save', async (req, res, next) => {
  try {
    const { courseId, title, subtitle, focusMode, sections } = req.body || {};
    const result = await saveCheatSheet({
      userId: req.user.id,
      courseId: courseId || null,
      title,
      subtitle,
      focusMode,
      sections,
    });
    return successResponse(res, result, 200, '已儲存考前大抄');
  } catch (err) {
    return handleAnalyticsError(res, err, next);
  }
});

export default router;
