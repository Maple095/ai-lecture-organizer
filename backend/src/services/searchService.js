import { query } from '../db/index.js';

/**
 * 輕量中文 2-gram 切詞演算法
 * 中文字串切成連續 2-gram 雙字；英數字串保留為小寫單詞
 * 例如 "學習 PostgreSQL 資料庫" -> "學習 postgre sql 資料 料庫"
 * @param {string} text
 * @returns {Array<string>}
 */
export function tokenizeChinese2Gram(text) {
  if (!text || typeof text !== 'string') return [];

  // 清除特殊標點符號
  const clean = text.trim();
  const tokens = [];

  // 匹配連續中文、英數單詞
  const regex = /[\u4e00-\u9fa5]+|[a-zA-Z0-9_-]+/g;
  const matches = clean.match(regex) || [];

  for (const segment of matches) {
    if (/^[\u4e00-\u9fa5]+$/.test(segment)) {
      // 中文字串：產生 2-gram
      if (segment.length === 1) {
        tokens.push(segment);
      } else {
        for (let i = 0; i < segment.length - 1; i++) {
          tokens.push(segment.slice(i, i + 2));
        }
      }
    } else {
      // 英數字元：轉為小寫單詞
      tokens.push(segment.toLowerCase());
    }
  }

  return tokens;
}

/**
 * 構建 PostgreSQL tsquery 查詢字串
 * @param {Array<string>} tokens
 * @param {'or'|'and'|'phrase'} [mode='or']
 * @returns {string}
 */
export function buildTsQueryString(tokens, mode = 'or') {
  if (!tokens || tokens.length === 0) return '';

  // 跳脫 tsquery 保留字元 (: * & | ! <-> ( ))
  const safeTokens = tokens.map(t => t.replace(/['":*&|!<>()\\]/g, '')).filter(t => t.length > 0);
  if (safeTokens.length === 0) return '';

  if (mode === 'and') {
    return safeTokens.join(' & ');
  } else if (mode === 'phrase') {
    // PostgreSQL <-> 相鄰運算子
    return safeTokens.join(' <-> ');
  } else {
    // 預設 OR 相關性搜尋
    return safeTokens.join(' | ');
  }
}

/**
 * 執行混合檢索查詢 (Full-Text 2-gram + 精確子字串加權評分，嚴格多租戶隔離)
 * @param {Object} params
 * @param {string} params.userId - 目前登入使用者 ID (強制綁定)
 * @param {string} params.queryStr - 搜尋關鍵字
 * @param {'or'|'and'|'phrase'} [params.mode='or']
 * @param {string} [params.courseId] - 選填，限定單一課程範圍
 * @param {string} [params.documentId] - 選填，限定單一講義範圍
 * @param {number} [params.limit=20]
 * @param {number} [params.offset=0]
 * @returns {Promise<Array<Object>>}
 */
export async function searchChunks({
  userId,
  queryStr,
  mode = 'or',
  courseId = null,
  documentId = null,
  documentIds = null,
  limit = 20,
  offset = 0,
}) {
  if (!queryStr || typeof queryStr !== 'string' || !queryStr.trim()) {
    return [];
  }

  const trimmedQuery = queryStr.trim();

  // 1. 中文 2-gram 切詞
  const tokens = tokenizeChinese2Gram(trimmedQuery);
  if (tokens.length === 0) {
    return [];
  }

  // 2. 構建 tsquery 字串
  const tsQueryStr = buildTsQueryString(tokens, mode);
  if (!tsQueryStr) {
    return [];
  }

  const l = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  const off = Math.max(0, parseInt(offset, 10) || 0);

  // 3. 參數化 SQL 查詢 (強制 user_id 隔離，支援課程與單文件範圍過濾)
  const params = [userId, tsQueryStr, `%${trimmedQuery}%`];
  let scopeFilters = '';

  if (courseId) {
    params.push(courseId);
    scopeFilters += `\n      AND d.course_id = $${params.length}`;
  }

  if (documentId) {
    params.push(documentId);
    scopeFilters += `\n      AND c.document_id = $${params.length}`;
  } else if (Array.isArray(documentIds) && documentIds.length > 0) {
    params.push(documentIds);
    scopeFilters += `\n      AND c.document_id = ANY($${params.length}::uuid[])`;
  }

  params.push(l);
  const limitIdx = params.length;
  params.push(off);
  const offsetIdx = params.length;

  // 4. 混合評分：ts_rank_cd 全文相關度 + 精確子字串匹配加權
  const sql = `
    SELECT c.id, c.document_id, c.chunk_index, c.content, c.source_location,
           COALESCE(
             c.page_number,
             (c.source_location->>'pageNumber')::int,
             (c.source_location->>'slideNumber')::int
           ) AS page_number,
           d.original_filename, d.file_extension, d.course_id,
           (ts_rank_cd(c.search_vector, to_tsquery('simple', $2))
             + CASE WHEN c.content ILIKE $3 THEN 0.5 ELSE 0 END) AS rank
    FROM document_chunks c
    JOIN documents d ON d.id = c.document_id
    WHERE c.user_id = $1
      AND (c.search_vector @@ to_tsquery('simple', $2) OR c.content ILIKE $3)${scopeFilters}
    ORDER BY rank DESC, c.chunk_index ASC
    LIMIT $${limitIdx} OFFSET $${offsetIdx};
  `;

  const res = await query(sql, params);
  return res.rows;
}

/**
 * 依據範圍 (單一講義、課程或全部) 依序取得代表性文字切片 (供一鍵筆記與測驗使用)
 * @param {Object} params
 * @param {string} params.userId
 * @param {string} [params.courseId]
 * @param {string} [params.documentId]
 * @param {number} [params.limit=10]
 * @returns {Promise<Array<Object>>}
 */
export async function getChunksByScope({
  userId,
  courseId = null,
  documentId = null,
  documentIds = null,
  limit = 10,
}) {
  const l = Math.min(30, Math.max(1, parseInt(limit, 10) || 10));
  const params = [userId];
  let scopeFilters = '';

  if (courseId) {
    params.push(courseId);
    scopeFilters += `\n      AND d.course_id = $${params.length}`;
  }

  if (documentId) {
    params.push(documentId);
    scopeFilters += `\n      AND c.document_id = $${params.length}`;
  } else if (Array.isArray(documentIds) && documentIds.length > 0) {
    params.push(documentIds);
    scopeFilters += `\n      AND c.document_id = ANY($${params.length}::uuid[])`;
  }

  params.push(l);
  const limitIdx = params.length;

  const sql = `
    SELECT c.id, c.document_id, c.chunk_index, c.content, c.source_location,
           COALESCE(
             c.page_number,
             (c.source_location->>'pageNumber')::int,
             (c.source_location->>'slideNumber')::int
           ) AS page_number,
           d.original_filename, d.file_extension, d.course_id
    FROM document_chunks c
    JOIN documents d ON d.id = c.document_id
    WHERE c.user_id = $1
      AND d.status = 'completed'
      AND LENGTH(TRIM(c.content)) > 0${scopeFilters}
    ORDER BY d.created_at DESC, c.chunk_index ASC
    LIMIT $${limitIdx};
  `;

  const res = await query(sql, params);
  return res.rows;
}

export const searchService = {
  tokenizeChinese2Gram,
  buildTsQueryString,
  searchChunks,
  getChunksByScope,
};
