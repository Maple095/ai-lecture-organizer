import { Router } from 'express';
import { requireAuth } from '../middlewares/auth.js';
import { searchChunks } from '../services/searchService.js';
import {
  hybridSearchChunks,
  semanticSearchChunks,
  isSemanticSearchEnabled,
  getEmbeddingStatus,
  listDocumentsMissingEmbeddings,
} from '../services/embeddingService.js';
import { enqueueDocumentEmbedding } from '../jobs/jobQueue.js';
import { successResponse, errorResponse } from '../utils/response.js';

const router = Router();

// 全文檢索強制通過身分驗證 (資料隔離防護)
router.use(requireAuth);

/**
 * @route GET /api/search
 * @desc 搜尋講義內容
 * @query q - 搜尋關鍵字
 * @query strategy - keyword（預設，PostgreSQL FTS + 中文 2-gram）| semantic（pgvector 語意搜尋）| hybrid（兩者以 RRF 合併）
 * @query mode - 全文檢索模式 (or | and | phrase，預設 or)
 * @query courseId - 課程 ID 過濾
 * @query limit - 回傳筆數 (預設 20)
 * @query offset - 分頁位移（僅 keyword）
 */
router.get('/', async (req, res, next) => {
  try {
    const { q, mode, courseId, limit, offset } = req.query;
    const requested = ['semantic', 'hybrid'].includes(req.query.strategy) ? req.query.strategy : 'keyword';

    if (!q || !q.trim()) {
      return successResponse(res, { query: '', total: 0, items: [], strategy: requested }, 200);
    }

    const params = {
      userId: req.user.id,
      queryStr: q,
      mode: mode || 'or',
      courseId: courseId || null,
      limit: limit ? parseInt(limit, 10) : 20,
      offset: offset ? parseInt(offset, 10) : 0,
    };

    let items;
    let strategy = requested;
    if (requested === 'hybrid') {
      ({ items, strategy } = await hybridSearchChunks(params));
    } else if (requested === 'semantic') {
      if (!(await isSemanticSearchEnabled())) {
        return errorResponse(res, 'SEMANTIC_SEARCH_DISABLED', '語意搜尋尚未啟用（需設定 Embeddings API 金鑰與 pgvector）', 400);
      }
      items = await semanticSearchChunks(params);
    } else {
      items = await searchChunks(params);
    }

    return successResponse(res, {
      query: q,
      mode: mode || 'or',
      strategy,
      total: items.length,
      items,
    }, 200);
  } catch (err) {
    next(err);
  }
});

/**
 * @route GET /api/search/semantic/status
 * @desc 語意搜尋是否啟用、向量索引建立進度
 */
router.get('/semantic/status', async (req, res, next) => {
  try {
    return successResponse(res, await getEmbeddingStatus(req.user.id), 200);
  } catch (err) {
    next(err);
  }
});

/**
 * @route POST /api/search/semantic/reindex
 * @desc 為尚未建立向量的講義補建語意索引（排入背景佇列）
 */
router.post('/semantic/reindex', async (req, res, next) => {
  try {
    if (!(await isSemanticSearchEnabled())) {
      return errorResponse(res, 'SEMANTIC_SEARCH_DISABLED', '語意搜尋尚未啟用（需設定 Embeddings API 金鑰與 pgvector）', 400);
    }
    const docIds = await listDocumentsMissingEmbeddings(req.user.id);
    for (const documentId of docIds) {
      await enqueueDocumentEmbedding({ documentId, userId: req.user.id });
    }
    return successResponse(res, { queued: docIds.length }, 202, `已排入 ${docIds.length} 份講義建立語意索引`);
  } catch (err) {
    next(err);
  }
});

export default router;
