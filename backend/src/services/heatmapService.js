import { query } from '../db/index.js';
import { searchService } from './searchService.js';
import { resolveAiProvider, callCompletionWithRetry } from './aiService.js';
import { safeParseLLMJson } from '../utils/jsonHelper.js';

function normalizeCourseScope(courseId) {
  if (!courseId || courseId === 'all') return null;
  if (courseId === 'uncategorized') return 'uncategorized';
  return courseId;
}

function appendCourseCondition(scope, params, alias = '') {
  const prefix = alias ? `${alias}.` : '';
  if (scope === 'uncategorized') {
    return ` AND ${prefix}course_id IS NULL`;
  }
  if (scope) {
    params.push(scope);
    return ` AND ${prefix}course_id = $${params.length}`;
  }
  return '';
}

/**
 * 將考古題切片拆解為獨立題幹或核心關鍵句，供混合檢索比對講義切片
 */
export function extractExamQuestions(text) {
  if (!text || typeof text !== 'string') return [];
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const splitParts = normalized
    .split(/(?:^|\n)\s*(?:Q?\d+[\.\)、:]|\(\d+\)|[一二三四五六七八九十]+、)\s+|\n{2,}/)
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter((part) => part.length >= 6);

  const candidates = splitParts.length > 0 ? splitParts : [normalized.replace(/\s+/g, ' ').trim()];
  return candidates
    .map((q) => q.slice(0, 160))
    .filter((q) => q.length >= 4);
}

/**
 * 分析考古題與講義切片的命中熱力圖，並更新 document_chunks 的命中統計
 */
export async function analyzeExamHeatmap({ userId, courseId = null }) {
  const scope = normalizeCourseScope(courseId);

  const examParams = [userId];
  const examScopeSql = appendCourseCondition(scope, examParams);
  const examDocsRes = await query(
    `SELECT id, original_filename, course_id
     FROM documents
     WHERE user_id = $1
       AND status = 'completed'
       AND doc_category = 'exam'${examScopeSql}
     ORDER BY created_at DESC;`,
    examParams
  );
  const examDocs = examDocsRes.rows;

  const lectureParams = [userId];
  const lectureScopeSql = appendCourseCondition(scope, lectureParams);
  const lectureDocsRes = await query(
    `SELECT id, original_filename, course_id
     FROM documents
     WHERE user_id = $1
       AND status = 'completed'
       AND COALESCE(doc_category, 'lecture') = 'lecture'${lectureScopeSql}
     ORDER BY created_at DESC;`,
    lectureParams
  );
  const lectureDocs = lectureDocsRes.rows;
  const lectureDocIds = lectureDocs.map((d) => d.id);

  // 先重置範圍內講義切片的熱力圖統計
  if (lectureDocIds.length > 0) {
    await query(
      `UPDATE document_chunks
       SET exam_hit_count = 0, matched_exam_titles = '{}'
       WHERE user_id = $1 AND document_id = ANY($2::uuid[]);`,
      [userId, lectureDocIds]
    );
  }

  if (examDocs.length === 0 || lectureDocs.length === 0) {
    return {
      totalExamDocs: examDocs.length,
      totalLectureDocs: lectureDocs.length,
      totalQuestions: 0,
      topHotChunks: [],
      hotspots: [],
      documentCoverage: lectureDocs.map((doc) => ({
        documentId: doc.id,
        filename: doc.original_filename,
        totalChunks: 0,
        hitChunks: 0,
        coverageRate: 0,
      })),
    };
  }

  const examDocIds = examDocs.map((d) => d.id);
  const examChunksRes = await query(
    `SELECT c.id, c.document_id, c.content, d.original_filename
     FROM document_chunks c
     JOIN documents d ON d.id = c.document_id
     WHERE c.user_id = $1 AND c.document_id = ANY($2::uuid[])
     ORDER BY d.created_at ASC, c.chunk_index ASC;`,
    [userId, examDocIds]
  );

  const questions = [];
  for (const row of examChunksRes.rows) {
    const extracted = extractExamQuestions(row.content);
    for (const q of extracted) {
      questions.push({
        examDocumentId: row.document_id,
        examTitle: row.original_filename,
        queryText: q,
      });
      if (questions.length >= 60) break;
    }
    if (questions.length >= 60) break;
  }

  const chunkHitsMap = new Map();
  const searchCourseId = scope && scope !== 'uncategorized' ? scope : null;

  for (const item of questions) {
    const matched = await searchService.searchChunks({
      userId,
      queryStr: item.queryText,
      mode: 'or',
      courseId: searchCourseId,
      documentIds: lectureDocIds,
      limit: 3,
    });

    for (const chunk of matched) {
      if (!chunk || !chunk.id) continue;
      if (!chunkHitsMap.has(chunk.id)) {
        chunkHitsMap.set(chunk.id, {
          chunk,
          examDocIds: new Set(),
          titles: new Set(),
        });
      }
      const entry = chunkHitsMap.get(chunk.id);
      if (item.examDocumentId) {
        entry.examDocIds.add(item.examDocumentId);
      } else if (item.examTitle) {
        entry.examDocIds.add(item.examTitle);
      }
      if (item.examTitle) {
        entry.titles.add(item.examTitle);
      }
    }
  }

  const totalExamDocs = examDocs.length;

  for (const [chunkId, entry] of chunkHitsMap.entries()) {
    const hitCount = Math.min(entry.examDocIds.size, totalExamDocs);
    await query(
      `UPDATE document_chunks
       SET exam_hit_count = $1, matched_exam_titles = $2
       WHERE id = $3 AND user_id = $4;`,
      [hitCount, Array.from(entry.titles), chunkId, userId]
    );
  }

  // 計算各講義切片總數與覆蓋率
  const allLectureChunksRes = await query(
    `SELECT id, document_id
     FROM document_chunks
     WHERE user_id = $1 AND document_id = ANY($2::uuid[]);`,
    [userId, lectureDocIds]
  );

  const docStatsMap = new Map();
  for (const doc of lectureDocs) {
    docStatsMap.set(doc.id, {
      documentId: doc.id,
      filename: doc.original_filename,
      totalChunks: 0,
      hitChunks: 0,
      coverageRate: 0,
    });
  }

  for (const row of allLectureChunksRes.rows) {
    const stat = docStatsMap.get(row.document_id);
    if (!stat) continue;
    stat.totalChunks += 1;
    if (chunkHitsMap.has(row.id)) {
      stat.hitChunks += 1;
    }
  }

  const documentCoverage = Array.from(docStatsMap.values()).map((stat) => ({
    ...stat,
    coverageRate: stat.totalChunks > 0
      ? Math.round((stat.hitChunks / stat.totalChunks) * 1000) / 10
      : 0,
  }));

  const topHotChunks = Array.from(chunkHitsMap.values())
    .sort((a, b) => b.examDocIds.size - a.examDocIds.size)
    .slice(0, 10)
    .map((entry) => ({
      chunkId: entry.chunk.id,
      documentId: entry.chunk.document_id,
      filename: entry.chunk.original_filename,
      chunkIndex: entry.chunk.chunk_index,
      pageNumber: entry.chunk.page_number ?? null,
      content: entry.chunk.content,
      examHitCount: Math.min(entry.examDocIds.size, totalExamDocs),
      matchedExamTitles: Array.from(entry.titles),
    }));

  const hotspots = buildPageHotspots(
    Array.from(chunkHitsMap.values()).map((entry) => ({
      documentId: entry.chunk.document_id,
      documentTitle: entry.chunk.original_filename,
      pageNumber: entry.chunk.page_number ?? 1,
      hitCount: Math.min(entry.examDocIds.size, totalExamDocs),
      content: entry.chunk.content,
      matchedExamTitles: Array.from(entry.titles),
    })),
    totalExamDocs
  );

  return {
    totalExamDocs: examDocs.length,
    totalLectureDocs: lectureDocs.length,
    totalQuestions: questions.length,
    topHotChunks,
    hotspots,
    documentCoverage,
  };
}

/**
 * 將切片命中結果依 (documentId, pageNumber) 聚合為頁面熱點清單（已對單份考卷去重）
 */
export function buildPageHotspots(rows = [], maxExamDocs = null) {
  const cap = maxExamDocs !== null && maxExamDocs !== undefined ? Math.max(0, Number(maxExamDocs)) : null;
  const pageMap = new Map();
  for (const row of rows) {
    let hitCount = Number(row.hitCount || 0);
    if (cap !== null) hitCount = Math.min(hitCount, cap);
    if (hitCount <= 0) continue;
    const docId = row.documentId;
    const pageNum = Math.max(1, Number(row.pageNumber) || 1);
    const key = `${docId}::${pageNum}`;
    if (!pageMap.has(key)) {
      pageMap.set(key, {
        documentId: docId,
        documentTitle: row.documentTitle || '未命名講義',
        pageNumber: pageNum,
        hitCount,
        matchedTitles: new Set(Array.isArray(row.matchedExamTitles) ? row.matchedExamTitles : []),
        snippet: String(row.content || '').replace(/\s+/g, ' ').trim().slice(0, 90),
      });
    } else {
      const existing = pageMap.get(key);
      if (Array.isArray(row.matchedExamTitles)) {
        row.matchedExamTitles.forEach((t) => existing.matchedTitles.add(t));
      }
      const nextCount = Math.max(existing.hitCount, hitCount, existing.matchedTitles.size);
      existing.hitCount = cap !== null ? Math.min(nextCount, cap) : nextCount;
    }
  }

  return Array.from(pageMap.values())
    .sort((a, b) => b.hitCount - a.hitCount || a.pageNumber - b.pageNumber)
    .map((item) => ({
      documentId: item.documentId,
      documentTitle: item.documentTitle,
      pageNumber: item.pageNumber,
      hitCount: cap !== null ? Math.min(item.hitCount, cap) : item.hitCount,
      matchedExamTitles: Array.from(item.matchedTitles),
      snippet: item.snippet,
    }));
}

/**
 * 查詢課程／全域現有的考點熱力圖統計（不重新執行掃描）
 */
export async function getCourseHeatmap({ userId, courseId = null }) {
  const scope = normalizeCourseScope(courseId);

  const examParams = [userId];
  let examCourseClause = '';
  if (scope === 'uncategorized') {
    examCourseClause = ' AND course_id IS NULL';
  } else if (scope) {
    examParams.push(scope);
    examCourseClause = ` AND course_id = $${examParams.length}`;
  }

  const examCountRes = await query(
    `SELECT COUNT(*)::int AS total
     FROM documents
     WHERE user_id = $1 AND status = 'completed' AND doc_category = 'exam'${examCourseClause};`,
    examParams
  );
  const totalExamDocs = Number(examCountRes.rows[0]?.total || 0);

  const chunkParams = [userId];
  let chunkCourseClause = '';
  if (scope === 'uncategorized') {
    chunkCourseClause = ' AND d.course_id IS NULL';
  } else if (scope) {
    chunkParams.push(scope);
    chunkCourseClause = ` AND d.course_id = $${chunkParams.length}`;
  }

  const hotChunksRes = await query(
    `SELECT c.document_id, d.original_filename AS document_title,
            COALESCE(
              c.page_number,
              (c.source_location->>'pageNumber')::int,
              (c.source_location->>'slideNumber')::int,
              1
            ) AS page_number,
            COALESCE(c.exam_hit_count, 0) AS hit_count,
            COALESCE(c.matched_exam_titles, '{}') AS matched_exam_titles,
            c.content
     FROM document_chunks c
     JOIN documents d ON d.id = c.document_id
     WHERE c.user_id = $1
       AND d.status = 'completed'
       AND COALESCE(d.doc_category, 'lecture') = 'lecture'
       AND COALESCE(c.exam_hit_count, 0) > 0${chunkCourseClause}
     ORDER BY c.exam_hit_count DESC, c.chunk_index ASC
     LIMIT 80;`,
    chunkParams
  );

  const hotspots = buildPageHotspots(
    hotChunksRes.rows.map((r) => ({
      documentId: r.document_id,
      documentTitle: r.document_title,
      pageNumber: r.page_number,
      hitCount: r.hit_count,
      matchedExamTitles: r.matched_exam_titles,
      content: r.content,
    })),
    totalExamDocs
  );

  return {
    totalExamDocs,
    hotspots,
  };
}

/**
 * 取得單一講義的所有切片與考古題命中熱力圖資訊
 */
export async function getDocumentHeatmap({ userId, documentId }) {
  const docRes = await query(
    `SELECT id, original_filename, COALESCE(doc_category, 'lecture') AS doc_category, status
     FROM documents
     WHERE id = $1 AND user_id = $2;`,
    [documentId, userId]
  );
  if (docRes.rowCount === 0) {
    const err = new Error('查無此講義或您無權限存取');
    err.code = 'DOCUMENT_NOT_FOUND';
    err.status = 404;
    throw err;
  }

  const chunksRes = await query(
    `SELECT id, chunk_index,
            COALESCE(
              page_number,
              (source_location->>'pageNumber')::int,
              (source_location->>'slideNumber')::int
            ) AS page_number,
            content,
            COALESCE(exam_hit_count, 0) AS exam_hit_count,
            COALESCE(matched_exam_titles, '{}') AS matched_exam_titles
     FROM document_chunks
     WHERE document_id = $1 AND user_id = $2
     ORDER BY chunk_index ASC;`,
    [documentId, userId]
  );

  return {
    document: docRes.rows[0],
    chunks: chunksRes.rows,
  };
}

export function parsePredictionsJson(rawText) {
  if (!rawText || typeof rawText !== 'string') return [];

  let parsed = null;
  try {
    parsed = safeParseLLMJson(rawText);
  } catch {
    return [];
  }

  const list = Array.isArray(parsed)
    ? parsed
    : (Array.isArray(parsed?.predictions) ? parsed.predictions : []);

  return list
    .filter((item) => item && typeof item.question === 'string' && item.question.trim())
    .slice(0, 5)
    .map((item) => ({
      question: item.question.trim(),
      answer: String(item.answer || '').trim(),
      explanation: String(item.explanation || '').trim(),
      sourceDocTitle: String(item.sourceDocTitle || '').trim(),
      pageNumber: item.pageNumber != null ? Number(item.pageNumber) || null : null,
      reason: String(item.reason || '').trim(),
    }));
}

/**
 * 依據冷門未考重點段落（exam_hit_count = 0）預測高機率新考題
 */
export async function predictExamQuestions({
  userId,
  courseId = null,
  apiKey = null,
  baseUrl = null,
  model = null,
}) {
  const scope = normalizeCourseScope(courseId);

  const coldParams = [userId];
  const coldScopeSql = appendCourseCondition(scope, coldParams, 'd');
  const coldChunksRes = await query(
    `SELECT c.id, c.document_id, c.chunk_index, c.content,
            COALESCE(
              c.page_number,
              (c.source_location->>'pageNumber')::int,
              (c.source_location->>'slideNumber')::int
            ) AS page_number,
            d.original_filename
     FROM document_chunks c
     JOIN documents d ON d.id = c.document_id
     WHERE c.user_id = $1
       AND d.status = 'completed'
       AND COALESCE(d.doc_category, 'lecture') = 'lecture'
       AND COALESCE(c.exam_hit_count, 0) = 0
       AND LENGTH(TRIM(c.content)) > 0${coldScopeSql}
     ORDER BY CASE WHEN c.content ~* '(定義|公式|定理|原理|演算法|複雜度|性質|步驟|=|→)' THEN 0 ELSE 1 END,
              LENGTH(c.content) DESC
     LIMIT 8;`,
    coldParams
  );

  if (coldChunksRes.rowCount === 0) {
    const err = new Error('目前範圍內尚無未考過之冷門講義段落可供預測');
    err.code = 'NO_COLD_CHUNKS_FOUND';
    err.status = 404;
    throw err;
  }

  const examParams = [userId];
  const examScopeSql = appendCourseCondition(scope, examParams, 'd');
  const examSamplesRes = await query(
    `SELECT c.content, d.original_filename
     FROM document_chunks c
     JOIN documents d ON d.id = c.document_id
     WHERE c.user_id = $1
       AND d.status = 'completed'
       AND d.doc_category = 'exam'${examScopeSql}
     ORDER BY d.created_at DESC, c.chunk_index ASC
     LIMIT 4;`,
    examParams
  );

  const coldContext = coldChunksRes.rows
    .map((c, idx) => `[未考講義段落 ${idx + 1}] 檔名：${c.original_filename}（頁碼：${c.page_number ?? '未知'}）\n${c.content}`)
    .join('\n\n');

  const examStyleContext = examSamplesRes.rowCount > 0
    ? examSamplesRes.rows.map((e, idx) => `[考古題風格範例 ${idx + 1}] ${e.original_filename}\n${e.content.slice(0, 400)}`).join('\n\n')
    : '（目前無考古題範例，請以大學期中/期末考常見簡答或計算證明風格出題）';

  const provider = resolveAiProvider({ apiKey, baseUrl, model });

  const systemPrompt = `你是一位精準分析大學考試趨勢的教授與命題顧問。
請根據下方「尚未被考古題考過的核心講義段落（含定義或公式）」與「歷屆考古題出題風格」，預測 3 到 5 題今年最有可能新出的高機率考題。
請只回傳純 JSON 物件（不要任何 Markdown 標記以外的文字），格式如下：
{
  "predictions": [
    {
      "question": "預測考題題目",
      "answer": "標準答案",
      "explanation": "詳細解題步驟或觀念說明",
      "sourceDocTitle": "來源講義檔名",
      "pageNumber": 1,
      "reason": "為何今年高機率命題（例如：屬核心定義且歷屆尚未出題）"
    }
  ]
}`;

  const userPrompt = `【尚未考過之核心講義段落】：\n${coldContext}\n\n【歷屆考古題風格參考】：\n${examStyleContext}`;

  const aiResult = await callCompletionWithRetry(provider, {
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    temperature: 0.4,
    maxTokens: 2000,
  });

  const predictions = parsePredictionsJson(aiResult.content);
  return {
    predictions,
    coldChunkCount: coldChunksRes.rowCount,
    model: aiResult.model,
  };
}
