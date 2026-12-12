import { v4 as uuidv4 } from 'uuid';
import { query } from '../db/index.js';
import { resolveAiProvider, callCompletionWithRetry } from './aiService.js';
import { safeParseLLMJson } from '../utils/jsonHelper.js';
import { analyzeExamHeatmap } from './heatmapService.js';

function normalizeCourseId(courseId) {
  if (!courseId || courseId === 'all' || courseId === 'uncategorized') return null;
  return courseId;
}

async function getTotalExamDocsCount({ userId, courseId = null }) {
  const normalizedCourseId = normalizeCourseId(courseId);
  const params = [userId];
  let courseClause = '';
  if (courseId === 'uncategorized') {
    courseClause = ' AND course_id IS NULL';
  } else if (normalizedCourseId) {
    params.push(normalizedCourseId);
    courseClause = ` AND course_id = $${params.length}`;
  }
  const res = await query(
    `SELECT COUNT(*)::int AS total_exams
     FROM documents
     WHERE user_id = $1 AND status = 'completed' AND doc_category = 'exam'${courseClause};`,
    params
  );
  if (res.rowCount > 0 && res.rows[0]?.total_exams !== undefined) {
    return Math.max(0, Number(res.rows[0].total_exams));
  }
  return null;
}

function capSectionsExamHitCount(sections = [], totalExamDocs = null) {
  if (!Array.isArray(sections) || totalExamDocs === null || totalExamDocs === undefined) {
    return Array.isArray(sections) ? sections : [];
  }
  const cap = Math.max(0, Number(totalExamDocs));
  return sections.map((sec) => ({
    ...sec,
    items: Array.isArray(sec.items)
      ? sec.items.map((it) => ({
          ...it,
          examHitCount: Math.min(Math.max(0, Number(it.examHitCount || 0)), cap),
        }))
      : [],
  }));
}

const FOCUS_INSTRUCTIONS = {
  comprehensive: '全能綜合：均衡涵蓋核心定義、重要公式、關鍵推論與常見考點。',
  formulas: '公式與定理速查：優先萃取所有數學公式、統計式、定理條件與適用範圍，務必精確。',
  comparisons: '易混淆對比與陷阱：優先彙整易混淆觀念比較（使用 Markdown 表格或對照卡片）、反例與解題陷阱。',
};

export function parseCheatSheetJson(rawText, fallbackChunks = [], totalExamDocs = null) {
  if (!rawText || typeof rawText !== 'string') {
    return null;
  }

  let parsed = null;
  try {
    parsed = safeParseLLMJson(rawText);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object') return null;

  const chunkByDocId = new Map();
  const chunkByDocPage = new Map();
  for (const ch of fallbackChunks) {
    if (!chunkByDocId.has(ch.document_id)) {
      chunkByDocId.set(ch.document_id, ch);
    }
    const pKey = `${ch.document_id}::${Number(ch.page_number || 1)}`;
    const existing = chunkByDocPage.get(pKey);
    if (!existing || Number(ch.exam_hit_count || 0) > Number(existing.exam_hit_count || 0)) {
      chunkByDocPage.set(pKey, ch);
    }
  }
  const defaultChunk = fallbackChunks[0] || {};
  const cap = totalExamDocs !== null && totalExamDocs !== undefined ? Math.max(0, Number(totalExamDocs)) : null;

  const rawSections = Array.isArray(parsed.sections) ? parsed.sections : [];
  const sections = rawSections
    .filter((sec) => sec && (sec.heading || Array.isArray(sec.items)))
    .map((sec) => {
      const items = (Array.isArray(sec.items) ? sec.items : [])
        .filter((it) => it && (it.concept || it.content))
        .map((it) => {
          const matchedDocChunk = chunkByDocId.get(it.documentId) || defaultChunk;
          const docId = it.documentId || matchedDocChunk.document_id || null;
          const docTitle = String(it.documentTitle || matchedDocChunk.original_filename || '講義').trim();
          const pageNumber = Math.max(1, Number(it.pageNumber ?? matchedDocChunk.page_number ?? 1) || 1);
          const matchedPageChunk = chunkByDocPage.get(`${docId}::${pageNumber}`) || matchedDocChunk;
          const rawHitCount = Math.max(
            0,
            Number(matchedPageChunk.exam_hit_count ?? it.examHitCount ?? 0) || 0
          );
          const examHitCount = cap !== null ? Math.min(rawHitCount, cap) : rawHitCount;

          return {
            concept: String(it.concept || '重點概念').trim(),
            content: String(it.content || '').trim(),
            tip: it.tip ? String(it.tip).trim() : '',
            sourceQuote: it.sourceQuote ? String(it.sourceQuote).trim() : '',
            documentId: docId,
            documentTitle: docTitle,
            pageNumber,
            examHitCount,
          };
        });

      return {
        heading: String(sec.heading || '核心考點').trim(),
        type: sec.type === 'comparison_table' ? 'comparison_table' : 'cards',
        items,
      };
    })
    .filter((sec) => sec.items.length > 0);

  if (sections.length === 0) return null;

  return {
    title: String(parsed.title || '考前重點急救大抄').trim(),
    subtitle: String(parsed.subtitle || '').trim(),
    sections,
  };
}

/**
 * 儲存或更新使用者的考前大抄至 cheat_sheets 資料表
 */
export async function saveCheatSheet({
  userId,
  courseId = null,
  title = '考前重點急救大抄',
  subtitle = '',
  focusMode = 'comprehensive',
  sections = [],
}) {
  const normalizedCourseId = normalizeCourseId(courseId);
  const cleanTitle = String(title || '考前重點急救大抄').trim().slice(0, 255);
  const cleanSubtitle = String(subtitle || '').trim();
  const cleanMode = FOCUS_INSTRUCTIONS[focusMode] ? focusMode : 'comprehensive';
  const safeSections = Array.isArray(sections) ? sections : [];

  let existingRes;
  if (normalizedCourseId) {
    existingRes = await query(
      'SELECT id FROM cheat_sheets WHERE user_id = $1 AND course_id = $2 LIMIT 1;',
      [userId, normalizedCourseId]
    );
  } else {
    existingRes = await query(
      'SELECT id FROM cheat_sheets WHERE user_id = $1 AND course_id IS NULL LIMIT 1;',
      [userId]
    );
  }

  let row;
  if (existingRes.rowCount > 0) {
    const updateRes = await query(
      `UPDATE cheat_sheets
       SET title = $1, subtitle = $2, focus_mode = $3, sections_json = $4::jsonb, updated_at = NOW()
       WHERE id = $5 AND user_id = $6
       RETURNING id, course_id, title, subtitle, focus_mode, sections_json, updated_at;`,
      [cleanTitle, cleanSubtitle, cleanMode, JSON.stringify(safeSections), existingRes.rows[0].id, userId]
    );
    row = updateRes.rows[0];
  } else {
    const id = uuidv4();
    const insertRes = await query(
      `INSERT INTO cheat_sheets (id, user_id, course_id, title, subtitle, focus_mode, sections_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
       RETURNING id, course_id, title, subtitle, focus_mode, sections_json, updated_at;`,
      [id, userId, normalizedCourseId, cleanTitle, cleanSubtitle, cleanMode, JSON.stringify(safeSections)]
    );
    row = insertRes.rows[0];
  }

  return {
    id: row.id,
    courseId: row.course_id,
    title: row.title,
    subtitle: row.subtitle,
    focusMode: row.focus_mode,
    sections: row.sections_json || [],
    updatedAt: row.updated_at,
  };
}

/**
 * 讀取使用者已儲存的最新考前大抄
 */
export async function getCheatSheet({ userId, courseId = null }) {
  const normalizedCourseId = normalizeCourseId(courseId);
  let res;

  if (normalizedCourseId) {
    res = await query(
      `SELECT id, course_id, title, subtitle, focus_mode, sections_json, updated_at
       FROM cheat_sheets
       WHERE user_id = $1 AND course_id = $2
       ORDER BY updated_at DESC
       LIMIT 1;`,
      [userId, normalizedCourseId]
    );
  } else {
    res = await query(
      `SELECT id, course_id, title, subtitle, focus_mode, sections_json, updated_at
       FROM cheat_sheets
       WHERE user_id = $1
       ORDER BY updated_at DESC
       LIMIT 1;`,
      [userId]
    );
  }

  if (res.rowCount === 0) {
    return {
      id: null,
      courseId: normalizedCourseId,
      title: '',
      subtitle: '',
      focusMode: 'comprehensive',
      sections: [],
      updatedAt: null,
    };
  }

  const row = res.rows[0];
  const totalExamDocs = await getTotalExamDocsCount({ userId, courseId });
  return {
    id: row.id,
    courseId: row.course_id,
    title: row.title,
    subtitle: row.subtitle,
    focusMode: row.focus_mode,
    sections: capSectionsExamHitCount(row.sections_json || [], totalExamDocs),
    updatedAt: row.updated_at,
  };
}

/**
 * 依據選定課程/講義與考古題熱點權重，生成結構化 A4 考前大抄並自動持久化
 */
export async function generateCheatSheet({
  userId,
  courseId = null,
  documentIds = null,
  focusMode = 'comprehensive',
  prioritizeExamHits = true,
  condenseToOnePage = false,
  apiKey = null,
  baseUrl = null,
  model = null,
}) {
  const normalizedCourseId = normalizeCourseId(courseId);
  const docIdList = Array.isArray(documentIds) ? documentIds.filter(Boolean) : [];
  const cleanMode = FOCUS_INSTRUCTIONS[focusMode] ? focusMode : 'comprehensive';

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

  const orderClause = prioritizeExamHits
    ? 'COALESCE(c.exam_hit_count, 0) DESC, d.created_at DESC, c.chunk_index ASC'
    : 'd.created_at DESC, c.chunk_index ASC';

  const totalExamDocs = await getTotalExamDocsCount({ userId, courseId });

  const fetchChunks = () => query(
    `SELECT c.id, c.document_id, c.chunk_index, c.content,
            COALESCE(
              c.page_number,
              (c.source_location->>'pageNumber')::int,
              (c.source_location->>'slideNumber')::int,
              1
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
     ORDER BY ${orderClause}
     LIMIT 24;`,
    params
  );

  let chunksRes = await fetchChunks();

  if (chunksRes.rowCount === 0) {
    const err = new Error('目前選定範圍內尚無已解析的講義內容，無法生成考前大抄');
    err.code = 'NO_CHUNKS_FOUND';
    err.status = 404;
    throw err;
  }

  // 若偵測到舊版未去重的 exam_hit_count > 考卷總份數，自動重新執行單份考卷去重熱力圖掃描
  if (
    totalExamDocs !== null
    && chunksRes.rows.some((c) => Number(c.exam_hit_count || 0) > totalExamDocs)
  ) {
    await analyzeExamHeatmap({ userId, courseId: normalizedCourseId || courseId });
    chunksRes = await fetchChunks();
  }

  const chunks = chunksRes.rows.map((c) => ({
    ...c,
    exam_hit_count: totalExamDocs !== null
      ? Math.min(Math.max(0, Number(c.exam_hit_count || 0)), totalExamDocs)
      : Math.max(0, Number(c.exam_hit_count || 0)),
  }));
  const contextText = chunks
    .map((c, idx) => (
      `[素材 ${idx + 1}] documentId="${c.document_id}" documentTitle="${c.original_filename}" pageNumber=${c.page_number} examHitCount=${c.exam_hit_count}\n${c.content.slice(0, 520)}`
    ))
    .join('\n\n');

  const provider = resolveAiProvider({ apiKey, baseUrl, model });

  const densityRule = condenseToOnePage
    ? '單頁 A4 極致濃縮模式：全份大抄最多 3 個主題區塊、總卡片數控制在 6~9 張以內，每張卡片 content 控制在 80 字以內，確保單面 A4 完美容納。'
    : '標準雙欄／三欄 A4 模式：組織 3~5 個主題區塊、共 8~14 張高密度重點卡片，涵蓋完整考前必背核心。';

  const systemPrompt = `你是一位擅長製作大學「A4 考前急救大抄（Cheat Sheet）」的頂尖助教。
請「嚴格依據」下方講義素材，產出一份精準標註出處頁碼與考點熱度的結構化大抄 JSON。
側重模式：${FOCUS_INSTRUCTIONS[cleanMode]}
篇幅規範：${densityRule}
排版與格式規定：
1. 只回傳純 JSON 物件，禁止任何 Markdown 圍欄以外的多餘文字。
2. 所有數學公式與變數代號（包含標題 \`heading\`、\`concept\`、\`content\` 與提示欄 \`tip\`）一律使用成對的標準 LaTeX \`$...$\` 包裹，嚴禁出現未成對的 \`$\` 符號；不等號一律用 \`\\neq\`、小於等於 \`\\leq\`、大於等於 \`\\geq\`（嚴禁寫 \`/=\`、\`!=\`、\`<=\`、\`>=\`）。
3. **符號可讀性**：標題或公式中若出現代號（如 \`$c$\`、\`$\\alpha$\`、\`$T$\`、\`$S^2$\`），必須在標題或首句寫明其中文意義（例如寫成「臨界值 $c$（拒絕 $H_0$ 的門檻）的決定」），避免只寫單一字母代號。
4. 每張卡片必須精確填入對應素材的 \`documentId\`、\`documentTitle\`、\`pageNumber\` 與 \`examHitCount\`。每個素材的 \`examHitCount\` 為系統實測去重後的歷屆考卷數，嚴禁自行編造、加總或放大此數字（目前範圍內共有 ${totalExamDocs !== null ? totalExamDocs : '若干'} 份歷屆考卷，任何卡片的 \`examHitCount\` 絕不可超過考卷總份數）。
5. **原文逐字引文（\`sourceQuote\`）**：每張卡片必須包含必填欄位 \`sourceQuote\`，請從對應講義素材原文中「一字不改」直接複製 1～2 句關鍵原句（保留原本的英文／中文與數學符號，例如 \`"This is a right-tailed test since we reject H0 only when t >= E(T | H0)"\`），嚴禁自行翻譯或改寫 \`sourceQuote\`，供前端於 PDF 原頁精準高亮定位。
JSON 格式如下：
{
  "title": "大抄主標題",
  "subtitle": "一句話考前範圍摘要",
  "sections": [
    {
      "heading": "主題區塊標題",
      "type": "cards",
      "items": [
        {
          "concept": "概念或公式名稱",
          "content": "精簡重點與 $LaTeX$ 公式",
          "tip": "考前速記口訣或常見陷阱（選填）",
          "sourceQuote": "從素材原文直接複製的 1~2 句未翻譯關鍵原句",
          "documentId": "來源 documentId",
          "documentTitle": "來源講義檔名",
          "pageNumber": 1,
          "examHitCount": 0
        }
      ]
    }
  ]
}`;

  let aiResult = await callCompletionWithRetry(provider, {
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: `【講義素材】：\n${contextText}` },
    ],
    temperature: 0.3,
    maxTokens: 4096,
    responseFormat: { type: 'json_object' },
  });

  let parsed = parseCheatSheetJson(aiResult.content, chunks, totalExamDocs);
  if (!parsed) {
    console.warn('[CheatSheet Service] Initial LLM JSON parse failed, retrying once with temperature=0.2...');
    aiResult = await callCompletionWithRetry(provider, {
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: `【講義素材】：\n${contextText}` },
      ],
      temperature: 0.2,
      maxTokens: 4096,
      responseFormat: { type: 'json_object' },
    });
    parsed = parseCheatSheetJson(aiResult.content, chunks, totalExamDocs);
  }

  if (!parsed) {
    const err = new Error('AI 生成考前大抄格式異常，請稍後再試或縮小選定的講義範圍');
    err.code = 'CHEATSHEET_JSON_PARSE_FAILED';
    err.status = 502;
    throw err;
  }

  const saved = await saveCheatSheet({
    userId,
    courseId: normalizedCourseId,
    title: parsed.title,
    subtitle: parsed.subtitle,
    focusMode: cleanMode,
    sections: parsed.sections,
  });

  return {
    ...saved,
    model: aiResult.model,
  };
}
