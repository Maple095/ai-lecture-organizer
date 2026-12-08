import { v4 as uuidv4 } from 'uuid';
import { query } from '../db/index.js';
import { resolveAiProvider, callCompletionWithRetry } from './aiService.js';

function normalizeCourseId(courseId) {
  if (!courseId || courseId === 'all' || courseId === 'uncategorized') return null;
  return courseId;
}

export function parseConceptGraphJson(rawText, fallbackChunks = []) {
  if (!rawText || typeof rawText !== 'string') {
    return { nodes: [], edges: [] };
  }

  const cleaned = rawText
    .replace(/```json\s*/gi, '')
    .replace(/```\s*/g, '')
    .trim();

  let parsed = null;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const objMatch = cleaned.match(/\{[\s\S]*\}/);
    if (objMatch) {
      parsed = JSON.parse(objMatch[0]);
    }
  }

  const rawNodes = Array.isArray(parsed?.nodes) ? parsed.nodes : [];
  const rawEdges = Array.isArray(parsed?.edges) ? parsed.edges : [];

  const defaultChunk = fallbackChunks[0] || {};
  const nodeIdSet = new Set();

  const nodes = rawNodes
    .filter((n) => n && (n.label || n.id))
    .slice(0, 25)
    .map((n, idx) => {
      const id = String(n.id || `concept_${idx + 1}`).trim();
      nodeIdSet.add(id);
      const importanceNum = Number(n.importance);
      const importance = Number.isFinite(importanceNum)
        ? Math.min(5, Math.max(1, Math.round(importanceNum)))
        : 3;

      return {
        id,
        label: String(n.label || id).trim(),
        category: String(n.category || defaultChunk.course_name || defaultChunk.original_filename || '一般講義').trim(),
        importance,
        summary: String(n.summary || '').trim().slice(0, 60),
        sourceDocId: n.sourceDocId || defaultChunk.document_id || null,
        sourceDocTitle: String(n.sourceDocTitle || defaultChunk.original_filename || '').trim(),
        pageNumber: n.pageNumber != null ? (Number(n.pageNumber) || null) : (defaultChunk.page_number ?? null),
        examHitCount: Math.max(0, Number(n.examHitCount ?? defaultChunk.exam_hit_count ?? 0) || 0),
      };
    });

  const edges = rawEdges
    .filter((e) => e && e.source && e.target && nodeIdSet.has(String(e.source)) && nodeIdSet.has(String(e.target)))
    .map((e) => ({
      source: String(e.source).trim(),
      target: String(e.target).trim(),
      relation: String(e.relation || '相關').trim(),
    }));

  return { nodes, edges };
}

/**
 * 跨課程／跨講義抽取核心概念與關聯邊，並持久化至 concept_graphs 資料表
 */
export async function buildConceptGraph({
  userId,
  courseId = null,
  documentIds = null,
  apiKey = null,
  baseUrl = null,
  model = null,
}) {
  const normalizedCourseId = normalizeCourseId(courseId);
  const docIdList = Array.isArray(documentIds) ? documentIds.filter(Boolean) : [];

  const params = [userId];
  let scopeSql = '';

  if (docIdList.length > 0) {
    params.push(docIdList);
    scopeSql += ` AND c.document_id = ANY($${params.length}::uuid[])`;
  } else if (courseId === 'uncategorized') {
    scopeSql += ' AND d.course_id IS NULL';
  } else if (normalizedCourseId) {
    params.push(normalizedCourseId);
    scopeSql += ` AND d.course_id = $${params.length}`;
  }

  const chunksRes = await query(
    `SELECT c.id, c.document_id, c.chunk_index, c.content,
            COALESCE(
              c.page_number,
              (c.source_location->>'pageNumber')::int,
              (c.source_location->>'slideNumber')::int
            ) AS page_number,
            COALESCE(c.exam_hit_count, 0) AS exam_hit_count,
            d.original_filename,
            co.name AS course_name
     FROM document_chunks c
     JOIN documents d ON d.id = c.document_id
     LEFT JOIN courses co ON co.id = d.course_id
     WHERE c.user_id = $1
       AND d.status = 'completed'
       AND LENGTH(TRIM(c.content)) > 0${scopeSql}
     ORDER BY COALESCE(c.exam_hit_count, 0) DESC, d.created_at DESC, c.chunk_index ASC
     LIMIT 24;`,
    params
  );

  if (chunksRes.rowCount === 0) {
    const err = new Error('目前選定的範圍內尚無已解析的講義內容，無法建立知識關聯圖譜');
    err.code = 'NO_CHUNKS_FOUND';
    err.status = 404;
    throw err;
  }

  const chunks = chunksRes.rows;
  const contextText = chunks
    .map((c, idx) => {
      const cat = c.course_name || c.original_filename;
      return `[段落 ${idx + 1}] docId="${c.document_id}" title="${c.original_filename}" course="${cat}" page=${c.page_number ?? 1} examHits=${c.exam_hit_count}\n${c.content.slice(0, 500)}`;
    })
    .join('\n\n');

  const provider = resolveAiProvider({ apiKey, baseUrl, model });

  const systemPrompt = `你是一位擅長知識工程與教材結構化的教授。
請從下方跨講義／跨課程的代表性內容中，萃取出 12 到 25 個核心概念節點（nodes）與其邏輯關聯邊（edges）。
請只回傳純 JSON 物件，格式如下：
{
  "nodes": [
    {
      "id": "n1",
      "label": "概念名稱",
      "category": "所屬課程或講義名稱",
      "importance": 5,
      "summary": "50字內精簡定義",
      "sourceDocId": "對應的 docId",
      "sourceDocTitle": "對應講義檔名",
      "pageNumber": 1,
      "examHitCount": 0
    }
  ],
  "edges": [
    {
      "source": "n1",
      "target": "n2",
      "relation": "前置基礎"
    }
  ]
}
注意：relation 請使用如「前置基礎」、「演進為」、「應用於」、「對比差異」、「包含」等簡潔關係詞。`;

  const aiResult = await callCompletionWithRetry(provider, {
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: `【講義代表性內容】：\n${contextText}` },
    ],
    temperature: 0.3,
    maxTokens: 2800,
  });

  const { nodes, edges } = parseConceptGraphJson(aiResult.content, chunks);

  // 依 (user_id, course_id) 更新或新建圖譜記錄
  let existingRes;
  if (normalizedCourseId) {
    existingRes = await query(
      `SELECT id FROM concept_graphs WHERE user_id = $1 AND course_id = $2 LIMIT 1;`,
      [userId, normalizedCourseId]
    );
  } else {
    existingRes = await query(
      `SELECT id FROM concept_graphs WHERE user_id = $1 AND course_id IS NULL LIMIT 1;`,
      [userId]
    );
  }

  let savedRow;
  if (existingRes.rowCount > 0) {
    const updateRes = await query(
      `UPDATE concept_graphs
       SET nodes_json = $1::jsonb, edges_json = $2::jsonb, updated_at = NOW()
       WHERE id = $3 AND user_id = $4
       RETURNING id, user_id, course_id, nodes_json, edges_json, updated_at;`,
      [JSON.stringify(nodes), JSON.stringify(edges), existingRes.rows[0].id, userId]
    );
    savedRow = updateRes.rows[0];
  } else {
    const graphId = uuidv4();
    const insertRes = await query(
      `INSERT INTO concept_graphs (id, user_id, course_id, nodes_json, edges_json)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb)
       RETURNING id, user_id, course_id, nodes_json, edges_json, updated_at;`,
      [graphId, userId, normalizedCourseId, JSON.stringify(nodes), JSON.stringify(edges)]
    );
    savedRow = insertRes.rows[0];
  }

  return {
    graphId: savedRow.id,
    courseId: savedRow.course_id,
    nodes: savedRow.nodes_json || nodes,
    edges: savedRow.edges_json || edges,
    updatedAt: savedRow.updated_at,
    model: aiResult.model,
  };
}

/**
 * 讀取使用者已儲存的知識關聯圖譜
 */
export async function getConceptGraph({ userId, courseId = null }) {
  const normalizedCourseId = normalizeCourseId(courseId);
  let res;

  if (normalizedCourseId) {
    res = await query(
      `SELECT id, course_id, nodes_json, edges_json, updated_at
       FROM concept_graphs
       WHERE user_id = $1 AND course_id = $2
       ORDER BY updated_at DESC
       LIMIT 1;`,
      [userId, normalizedCourseId]
    );
  } else {
    res = await query(
      `SELECT id, course_id, nodes_json, edges_json, updated_at
       FROM concept_graphs
       WHERE user_id = $1
       ORDER BY updated_at DESC
       LIMIT 1;`,
      [userId]
    );
  }

  if (res.rowCount === 0) {
    return {
      graphId: null,
      courseId: normalizedCourseId,
      nodes: [],
      edges: [],
      updatedAt: null,
    };
  }

  const row = res.rows[0];
  return {
    graphId: row.id,
    courseId: row.course_id,
    nodes: row.nodes_json || [],
    edges: row.edges_json || [],
    updatedAt: row.updated_at,
  };
}
