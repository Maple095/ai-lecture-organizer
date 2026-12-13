import { query as defaultQuery } from '../db/index.js';
import { config } from '../config/index.js';
import { resolveChatCompletionUrl } from '../ai/providerAdapter.js';
import { searchChunks } from './searchService.js';

/**
 * 語意搜尋（pgvector）
 *
 * 1. 文件解析完成後，背景佇列把每個文字切片送到 Embeddings API 轉成向量，存進 chunk_embeddings。
 * 2. 搜尋時把問題也轉成向量，用 cosine 距離找出「意思相近」的段落，
 *    就算用字不同（例如「虛擬化」和「VM」）也找得到。
 * 3. 混合搜尋（hybrid）用 Reciprocal Rank Fusion 合併全文檢索與語意搜尋的排名。
 *
 * 安全：只使用伺服器設定的金鑰與端點（不接受前端傳入 baseUrl），避免金鑰外洩與 SSRF。
 */

let vectorAvailableCache = null;

export function resetVectorAvailabilityCache() {
  vectorAvailableCache = null;
}

/** 資料庫是否已安裝 pgvector 且建立 chunk_embeddings 資料表 */
export async function isVectorStoreAvailable(query = defaultQuery) {
  if (vectorAvailableCache !== null) return vectorAvailableCache;
  try {
    const res = await query(`SELECT to_regclass('public.chunk_embeddings') IS NOT NULL AS ok;`);
    vectorAvailableCache = Boolean(res.rows[0]?.ok);
  } catch {
    vectorAvailableCache = false;
  }
  return vectorAvailableCache;
}

/** 是否已設定好 Embeddings API */
export function isEmbeddingConfigured(cfg = config.embedding) {
  return Boolean(!cfg.disabled && cfg.apiKey && cfg.baseUrl && cfg.model);
}

export async function isSemanticSearchEnabled(query = defaultQuery) {
  return isEmbeddingConfigured() && (await isVectorStoreAvailable(query));
}

export function resolveEmbeddingsUrl(baseUrl) {
  return resolveChatCompletionUrl(baseUrl).replace(/\/chat\/completions$/, '/embeddings');
}

/** pgvector 的文字表示法 '[0.1,0.2,...]' */
export function toVectorLiteral(vec) {
  return `[${vec.map((v) => (Number.isFinite(v) ? v : 0)).join(',')}]`;
}

/**
 * 呼叫 OpenAI 相容的 /embeddings API
 * @param {string[]} texts
 * @returns {Promise<number[][]>}
 */
export async function embedTexts(texts, { cfg = config.embedding, fetchImpl = fetch, timeoutMs = 30000 } = {}) {
  if (!isEmbeddingConfigured(cfg)) {
    const err = new Error('EMBEDDING_NOT_CONFIGURED: 尚未設定 Embeddings API 金鑰');
    err.code = 'EMBEDDING_NOT_CONFIGURED';
    throw err;
  }
  if (!texts.length) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(resolveEmbeddingsUrl(cfg.baseUrl), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.model,
        input: texts.map((t) => String(t).slice(0, 8000)),
        dimensions: cfg.dimensions,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Embeddings API HTTP ${res.status}: ${body.slice(0, 200)}`);
    }
    const data = await res.json();
    const items = Array.isArray(data?.data) ? [...data.data] : [];
    items.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    const vectors = items.map((d) => d.embedding);
    if (vectors.length !== texts.length || vectors.some((v) => !Array.isArray(v) || v.length !== cfg.dimensions)) {
      throw new Error(`Embeddings API 回傳格式不符（預期 ${texts.length} 筆、${cfg.dimensions} 維）`);
    }
    return vectors;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 為文件中尚未有向量的切片建立嵌入（背景工作呼叫）
 * @returns {Promise<{ embedded: number }>}
 */
export async function embedDocumentChunks(documentId, { query = defaultQuery, embed = embedTexts, cfg = config.embedding } = {}) {
  if (!(await isVectorStoreAvailable(query))) return { embedded: 0, skipped: 'NO_PGVECTOR' };

  let embedded = 0;
  // 分批處理，避免一次送太多文字給 API
  for (;;) {
    const res = await query(
      `SELECT c.id, c.user_id, c.content
         FROM document_chunks c
         LEFT JOIN chunk_embeddings e ON e.chunk_id = c.id
        WHERE c.document_id = $1 AND e.chunk_id IS NULL AND LENGTH(TRIM(c.content)) > 0
        ORDER BY c.chunk_index
        LIMIT $2;`,
      [documentId, cfg.batchSize]
    );
    if (res.rows.length === 0) break;

    const vectors = await embed(res.rows.map((r) => r.content), { cfg });
    for (let i = 0; i < res.rows.length; i += 1) {
      const row = res.rows[i];
      await query(
        `INSERT INTO chunk_embeddings (chunk_id, document_id, user_id, model, embedding)
         VALUES ($1, $2, $3, $4, $5::vector)
         ON CONFLICT (chunk_id) DO UPDATE SET embedding = EXCLUDED.embedding, model = EXCLUDED.model;`,
        [row.id, documentId, row.user_id, cfg.model, toVectorLiteral(vectors[i])]
      );
    }
    embedded += res.rows.length;
    if (res.rows.length < cfg.batchSize) break;
  }
  return { embedded };
}

function buildScopeFilters(params, { courseId, documentId, documentIds }) {
  let filters = '';
  if (courseId) {
    params.push(courseId);
    filters += ` AND d.course_id = $${params.length}`;
  }
  if (documentId) {
    params.push(documentId);
    filters += ` AND c.document_id = $${params.length}`;
  } else if (Array.isArray(documentIds) && documentIds.length > 0) {
    params.push(documentIds);
    filters += ` AND c.document_id = ANY($${params.length}::uuid[])`;
  }
  return filters;
}

/**
 * 語意搜尋：回傳與 searchChunks 相同欄位，另加 similarity（0~1，越大越相近）
 */
export async function semanticSearchChunks(
  { userId, queryStr, courseId = null, documentId = null, documentIds = null, limit = 20 },
  { query = defaultQuery, embed = embedTexts } = {}
) {
  if (!queryStr || !String(queryStr).trim()) return [];
  const [vector] = await embed([String(queryStr).trim()]);
  const l = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  const params = [userId, toVectorLiteral(vector)];
  const scope = buildScopeFilters(params, { courseId, documentId, documentIds });
  params.push(l);

  const res = await query(
    `SELECT c.id, c.document_id, c.chunk_index, c.content, c.source_location,
            COALESCE(c.page_number, (c.source_location->>'pageNumber')::int, (c.source_location->>'slideNumber')::int) AS page_number,
            d.original_filename, d.file_extension, d.course_id,
            1 - (e.embedding <=> $2::vector) AS similarity
       FROM chunk_embeddings e
       JOIN document_chunks c ON c.id = e.chunk_id
       JOIN documents d ON d.id = c.document_id
      WHERE e.user_id = $1${scope}
      ORDER BY e.embedding <=> $2::vector
      LIMIT $${params.length};`,
    params
  );
  return res.rows;
}

/**
 * Reciprocal Rank Fusion：score = Σ 1 / (k + rank)
 * 兩種搜尋都排前面的段落分數最高，不需要調整兩邊分數的尺度。
 */
export function reciprocalRankFusion(lists, { k = 60, limit = 20 } = {}) {
  const merged = new Map();
  lists.forEach(({ source, items }) => {
    items.forEach((item, idx) => {
      const existing = merged.get(item.id) || { ...item, rrf_score: 0, matched_by: [] };
      existing.rrf_score += 1 / (k + idx + 1);
      if (!existing.matched_by.includes(source)) existing.matched_by.push(source);
      if (item.similarity !== undefined) existing.similarity = item.similarity;
      if (item.rank !== undefined) existing.rank = item.rank;
      merged.set(item.id, existing);
    });
  });
  return [...merged.values()].sort((a, b) => b.rrf_score - a.rrf_score).slice(0, limit);
}

/**
 * 混合搜尋：全文檢索 + 語意搜尋。語意搜尋不可用或失敗時自動退回全文檢索。
 * @returns {Promise<{ items: Array, strategy: 'hybrid'|'keyword' }>}
 */
export async function hybridSearchChunks(params, deps = {}) {
  const limit = Math.min(100, Math.max(1, parseInt(params.limit, 10) || 20));
  const keywordSearch = deps.keywordSearch || searchChunks;
  const keywordPromise = keywordSearch({ ...params, mode: params.mode || 'or', limit: limit * 2, offset: 0 });

  const enabled = deps.semanticEnabled ?? (await isSemanticSearchEnabled(deps.query));
  if (!enabled) {
    return { items: (await keywordPromise).slice(0, limit), strategy: 'keyword' };
  }

  let semantic = [];
  try {
    semantic = await semanticSearchChunks(
      { ...params, queryStr: deps.semanticQuery || params.queryStr, limit: limit * 2 },
      deps
    );
  } catch (err) {
    console.warn('[Semantic Search] fallback to keyword search:', err.message);
    return { items: (await keywordPromise).slice(0, limit), strategy: 'keyword' };
  }
  const keyword = await keywordPromise;
  return {
    items: reciprocalRankFusion(
      [
        { source: 'keyword', items: keyword },
        { source: 'semantic', items: semantic },
      ],
      { limit }
    ),
    strategy: 'hybrid',
  };
}

/** 使用者的向量索引覆蓋率（給前端顯示與報告展示） */
export async function getEmbeddingStatus(userId, query = defaultQuery) {
  const configured = isEmbeddingConfigured();
  const available = await isVectorStoreAvailable(query);
  const totalRes = await query(`SELECT COUNT(*)::int AS n FROM document_chunks WHERE user_id = $1;`, [userId]);
  let embedded = 0;
  if (available) {
    const embRes = await query(`SELECT COUNT(*)::int AS n FROM chunk_embeddings WHERE user_id = $1;`, [userId]);
    embedded = embRes.rows[0]?.n || 0;
  }
  return {
    enabled: configured && available,
    embeddingConfigured: configured,
    pgvectorAvailable: available,
    model: configured ? config.embedding.model : null,
    totalChunks: totalRes.rows[0]?.n || 0,
    embeddedChunks: embedded,
  };
}

/** 找出使用者已解析完成、但還有切片沒有向量的文件（補建索引用） */
export async function listDocumentsMissingEmbeddings(userId, query = defaultQuery) {
  if (!(await isVectorStoreAvailable(query))) return [];
  const res = await query(
    `SELECT DISTINCT c.document_id
       FROM document_chunks c
       JOIN documents d ON d.id = c.document_id AND d.status = 'completed'
       LEFT JOIN chunk_embeddings e ON e.chunk_id = c.id
      WHERE c.user_id = $1 AND e.chunk_id IS NULL;`,
    [userId]
  );
  return res.rows.map((r) => r.document_id);
}
