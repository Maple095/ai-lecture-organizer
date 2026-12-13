import { config } from '../config/index.js';
import { errorResponse } from '../utils/response.js';
import { countServerKeyCallsToday, recordAiUsage } from '../services/usageService.js';

/** 需要計入使用量的 AI 端點（POST） */
export const AI_FEATURES = {
  '/api/chat/ask': 'chat',
  '/api/chat/ask/stream': 'chat',
  '/api/chat/study-notes': 'study_notes',
  '/api/chat/quiz': 'quiz',
  '/api/chat/flashcards': 'flashcards',
  '/api/chat/study-map': 'study_map',
  '/api/analytics/heatmap/analyze': 'heatmap',
  '/api/analytics/heatmap/predict': 'exam_predict',
  '/api/analytics/graph/build': 'concept_graph',
  '/api/analytics/cheatsheet/generate': 'cheatsheet',
};

/** 使用者是否自帶 AI 金鑰（body.apiKey 或 body.aiConfig.apiKey） */
export function hasUserApiKey(req) {
  const key = req.body?.apiKey || req.body?.aiConfig?.apiKey;
  return typeof key === 'string' && key.trim().length > 0;
}

/**
 * 每日配額檢查 + 使用量紀錄。必須放在 requireAuth 與 express.json 之後。
 */
export function aiUsageMiddleware(feature) {
  return async (req, res, next) => {
    if (req.method !== 'POST' || !req.user?.id) return next();
    const usedServerKey = !hasUserApiKey(req);
    const quota = config.quotas.aiDailyServerKey;

    try {
      if (usedServerKey && quota > 0) {
        const used = await countServerKeyCallsToday(req.user.id);
        if (used >= quota) {
          return errorResponse(
            res,
            'AI_QUOTA_EXCEEDED',
            `今天使用伺服器 AI 額度的 ${quota} 次已用完，明天 00:00 重置；也可以在「AI 設定」填入自己的 API Key 繼續使用`,
            429
          );
        }
      }
    } catch (err) {
      // 統計查詢失敗時不擋使用者（可用性優先），只記錄警告
      console.warn('[AI Usage] quota check failed:', err.message);
    }

    res.on('finish', () => {
      recordAiUsage({ userId: req.user.id, feature, usedServerKey, statusCode: res.statusCode }).catch((err) => {
        console.warn('[AI Usage] record failed:', err.message);
      });
    });
    next();
  };
}
