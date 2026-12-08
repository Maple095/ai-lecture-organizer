import { v4 as uuidv4 } from 'uuid';
import { query } from '../db/index.js';
import { config } from '../config/index.js';
import { searchService } from './searchService.js';
import { aiProvider, AiProviderAdapter } from '../ai/providerAdapter.js';

/**
 * 動態決定 AI Provider 實例：
 * 1. 前端傳入自訂 apiKey 時優先採用
 * 2. 否則回退伺服器預設環境變數 (DEFAULT_AI_* -> OPENAI_* -> config.ai)
 */
export function resolveAiProvider({ apiKey = null, baseUrl = null, model = null } = {}) {
  const customKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (customKey) {
    return new AiProviderAdapter({
      apiKey: customKey,
      baseUrl: (typeof baseUrl === 'string' && baseUrl.trim()) || process.env.DEFAULT_AI_BASE_URL || process.env.OPENAI_BASE_URL || config.ai.baseUrl,
      model: (typeof model === 'string' && model.trim()) || process.env.DEFAULT_AI_MODEL || process.env.OPENAI_MODEL || config.ai.model,
    });
  }

  const envApiKey = (process.env.DEFAULT_AI_API_KEY || process.env.OPENAI_API_KEY || config.ai.apiKey || '').trim();
  const envBaseUrl = (process.env.DEFAULT_AI_BASE_URL || process.env.OPENAI_BASE_URL || config.ai.baseUrl || '').trim();
  const envModel = (process.env.DEFAULT_AI_MODEL || process.env.OPENAI_MODEL || config.ai.model || '').trim();

  if (envApiKey) {
    return new AiProviderAdapter({
      apiKey: envApiKey,
      baseUrl: (typeof baseUrl === 'string' && baseUrl.trim()) || envBaseUrl,
      model: (typeof model === 'string' && model.trim()) || envModel,
    });
  }

  return aiProvider;
}

/**
 * 執行基於檢索內容的 RAG 智慧問答
 * @param {Object} params
 * @param {string} params.userId
 * @param {string} params.question
 * @param {string} [params.documentId]
 * @param {string} [params.apiKey] - 自訂 API 金鑰 (選填，優先採用)
 * @param {string} [params.baseUrl] - 自訂 API Base URL (選填)
 * @param {string} [params.model] - 自訂模型名稱 (選填)
 * @returns {Promise<{ answer: string, citations: Array<Object>, hasSufficientContext: boolean, model?: string }>}
 */
export async function askQuestionWithRag({
  userId,
  question,
  documentId = null,
  courseId = null,
  apiKey = null,
  baseUrl = null,
  model = null
}) {
  if (!question || !question.trim()) {
    const err = new Error('請輸入欲提問的問題');
    err.code = 'EMPTY_QUESTION';
    err.status = 400;
    throw err;
  }

  // 1. 檢索相關講義 Chunks (支援單一講義或單一課程範圍，嚴格多租戶隔離)
  let chunks = await searchService.searchChunks({
    userId,
    queryStr: question,
    mode: 'or',
    courseId: courseId || null,
    documentId: documentId || null,
    limit: 8,
  });

  // 2. 退回機制 (Broad-Query Fallback)：若全文檢索回傳 0 筆，改依 chunk_index 由小到大撈取前 8 個已解析段落
  if (chunks.length === 0) {
    chunks = await searchService.getChunksByScope({
      userId,
      courseId: courseId || null,
      documentId: documentId || null,
      limit: 8,
    });
    if (chunks.length > 0) {
      console.log(`[RAG Service] FTS returned 0 chunks; fallback retrieved ${chunks.length} leading chunks for broad query`);
    }
  }

  // 3. 只有在選定範圍內完全沒有任何已解析且非空的講義段落時，才回覆尚無講義
  if (chunks.length === 0) {
    return {
      answer: '目前尚無已解析的講義內容，請先上傳檔案。',
      citations: [],
      hasSufficientContext: false,
    };
  }

  const citations = chunks.map((c, idx) => {
    const pageNumber = c.page_number ?? c.source_location?.pageNumber ?? c.source_location?.slideNumber ?? null;
    return {
      citationIndex: idx + 1,
      chunkId: c.id,
      documentId: c.document_id,
      filename: c.original_filename,
      fileExtension: c.file_extension || null,
      pageNumber,
      sourceLocation: c.source_location,
      snippet: c.content.slice(0, 220),
    };
  });

  // 3. 組裝 Context 提示詞（附帶頁碼標示）
  const contextText = chunks.map((c, idx) => {
    const pageNum = c.page_number ?? c.source_location?.pageNumber ?? c.source_location?.slideNumber ?? null;
    const pageHint = pageNum ? ` (第 ${pageNum} 頁)` : '';
    return `[來源 ${idx + 1}] 檔案: ${c.original_filename}${pageHint}\n內容: ${c.content}`;
  }).join('\n\n');

  const systemPrompt = `你是一位專業且嚴謹的大學課程助教。
請「嚴格依據」下方提供的【參考講義片段】回答使用者的問題。
規則：
1. 你的回答必須完全基於提供的參考講義內容，嚴禁自行編造或引入未提及的事實。
2. 在回答每項重點或陳述時，請在句末精確引用對應的來源標記，例如 [來源 1] 或 [來源 2]。
3. 若參考講義中的內容不足以完整回答該問題，請明確說明講義僅涵蓋哪些部分，不可胡亂推測。
4. 使用繁體中文親切、條理分明地回覆。
5. 數學與科學公式排版規範：
   - 所有數學公式、統計機率式、上下標（如 $X_i$、$P(T=10)$、$2^n$）與化學式（如 $H_2O$），一律使用標準 LaTeX 語法包裹：行內公式使用單錢字號 \`$ ... $\`，獨立一行的重要算式使用雙錢字號 \`$$ ... $$\`。
   - 分數必須使用 \`\\frac{分子}{分母}\`，組合數必須使用 \`\\binom{n}{k}\`，嚴禁輸出裸露未包裹的 \`binom{}\`、\`frac{}\` 或純文字算式。`;

  const userPrompt = `【參考講義片段】：
${contextText}

【學生提問】：
${question}`;

  // 4. 動態決定 AI Provider 實例 (優先採用前端使用者傳入之自訂金鑰，未提供則回退伺服器預設 aiProvider)
  const provider = resolveAiProvider({ apiKey, baseUrl, model });

  console.log(`[RAG Service] Invoking AI completion for question "${question.slice(0, 40)}...", retrieved ${chunks.length} chunks`);

  try {
    const aiResult = await provider.generateChatCompletion({
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ],
      temperature: 0.2,
    });

    return {
      answer: aiResult.content,
      citations,
      hasSufficientContext: true,
      model: aiResult.model,
    };
  } catch (err) {
    console.error(`[RAG Service Error] AI call failed for user ${userId}: ${err.message}`);
    throw err;
  }
}

/**
 * 建立新對話 Session
 */
export async function createChatSession({ userId, title, documentId = null }) {
  const sessionId = uuidv4();
  const sessionTitle = title || '新講義問答對話';

  const sql = `
    INSERT INTO chat_sessions (id, user_id, document_id, title)
    VALUES ($1, $2, $3, $4)
    RETURNING id, user_id, document_id, title, created_at, updated_at;
  `;
  const res = await query(sql, [sessionId, userId, documentId || null, sessionTitle]);
  return res.rows[0];
}

/**
 * 取得使用者的對話 Session 清單
 */
export async function listChatSessions({ userId }) {
  const sql = `
    SELECT id, user_id, document_id, title, created_at, updated_at
    FROM chat_sessions
    WHERE user_id = $1
    ORDER BY updated_at DESC;
  `;
  const res = await query(sql, [userId]);
  return res.rows;
}

/**
 * 取得特定 Session 的對話歷史訊息
 */
export async function getChatMessages({ sessionId, userId }) {
  // 驗證 Session 所有權
  const checkSql = `SELECT id FROM chat_sessions WHERE id = $1 AND user_id = $2;`;
  const checkRes = await query(checkSql, [sessionId, userId]);
  if (checkRes.rowCount === 0) {
    const err = new Error('查無此對話紀錄或無權限存取');
    err.code = 'SESSION_NOT_FOUND';
    err.status = 404;
    throw err;
  }

  const sql = `
    SELECT id, session_id, role, content, source_chunks, created_at
    FROM chat_messages
    WHERE session_id = $1 AND user_id = $2
    ORDER BY created_at ASC;
  `;
  const res = await query(sql, [sessionId, userId]);
  return res.rows;
}

/**
 * 儲存一筆對話訊息 (強制校驗 Session 所屬權，防止跨租戶寫入)
 */
export async function saveChatMessage({ sessionId, userId, role, content, sourceChunks = null }) {
  const checkSql = `SELECT id FROM chat_sessions WHERE id = $1 AND user_id = $2;`;
  const checkRes = await query(checkSql, [sessionId, userId]);
  if (checkRes.rowCount === 0) {
    const err = new Error('查無此對話紀錄或無權限寫入');
    err.code = 'SESSION_NOT_FOUND';
    err.status = 404;
    throw err;
  }

  const msgId = uuidv4();
  const sql = `
    INSERT INTO chat_messages (id, session_id, user_id, role, content, source_chunks)
    VALUES ($1, $2, $3, $4, $5, $6)
    RETURNING id, session_id, role, content, source_chunks, created_at;
  `;
  const res = await query(sql, [
    msgId,
    sessionId,
    userId,
    role,
    content,
    sourceChunks ? JSON.stringify(sourceChunks) : null
  ]);

  await query(`UPDATE chat_sessions SET updated_at = NOW() WHERE id = $1 AND user_id = $2;`, [sessionId, userId]);
  return res.rows[0];
}

/**
 * 刪除特定對話 Session (多租戶隔離，關聯訊息將自動 CASCADE 刪除)
 */
export async function deleteChatSession({ sessionId, userId }) {
  const res = await query(
    'DELETE FROM chat_sessions WHERE id = $1 AND user_id = $2 RETURNING id;',
    [sessionId, userId]
  );
  if (res.rowCount === 0) {
    const err = new Error('查無此對話紀錄或無權限刪除');
    err.code = 'SESSION_NOT_FOUND';
    err.status = 404;
    throw err;
  }
  return { id: res.rows[0].id };
}

async function resolveStudyChunks({ userId, documentId = null, courseId = null, topic = '', limit = 8 }) {
  const cleanTopic = typeof topic === 'string' ? topic.trim() : '';
  let chunks = [];
  if (cleanTopic) {
    chunks = await searchService.searchChunks({
      userId,
      queryStr: cleanTopic,
      mode: 'or',
      courseId: courseId || null,
      documentId: documentId || null,
      limit,
    });
  }
  if (chunks.length === 0) {
    chunks = await searchService.getChunksByScope({
      userId,
      courseId: courseId || null,
      documentId: documentId || null,
      limit,
    });
  }
  return chunks;
}

function formatCitationsFromChunks(chunks) {
  return chunks.map((c, idx) => ({
    citationIndex: idx + 1,
    chunkId: c.id,
    documentId: c.document_id,
    filename: c.original_filename,
    fileExtension: c.file_extension || null,
    pageNumber: c.page_number ?? c.source_location?.pageNumber ?? c.source_location?.slideNumber ?? null,
    sourceLocation: c.source_location,
    snippet: c.content.slice(0, 220),
  }));
}

/**
 * 一鍵生成結構化學習筆記並保存至 notes 資料表
 */
export async function generateStudyNotes({
  userId,
  documentId = null,
  courseId = null,
  topic = '',
  apiKey = null,
  baseUrl = null,
  model = null,
}) {
  const chunks = await resolveStudyChunks({ userId, documentId, courseId, topic, limit: 8 });
  if (chunks.length === 0) {
    const err = new Error('目前選定的範圍內尚無已解析的講義內容，請先上傳並等待解析完成');
    err.code = 'NO_CHUNKS_FOUND';
    err.status = 404;
    throw err;
  }

  const citations = formatCitationsFromChunks(chunks);
  const contextText = chunks.map((c, idx) => {
    const pageNum = c.page_number ?? c.source_location?.pageNumber ?? c.source_location?.slideNumber ?? null;
    return `[來源 ${idx + 1}] ${c.original_filename}${pageNum ? ` (第 ${pageNum} 頁)` : ''}\n${c.content}`;
  }).join('\n\n');

  const provider = resolveAiProvider({ apiKey, baseUrl, model });

  const systemPrompt = `你是一位頂尖的大學課程筆記整理助教。
請「嚴格根據」提供的講義片段，整理出一份結構清晰、方便考前複習的繁體中文 Markdown 學習筆記：
1. 使用清晰的階層標題（## 核心概念、## 重點整理、## 關鍵名詞／公式、## 複習建議）。
2. 重要概念請用條列式或 Markdown 表格比較。
3. 數學與科學公式排版規範：所有數學公式、統計機率式、上下標（如 $X_i$、$P(T=10)$、$2^n$）與化學式，一律使用標準 LaTeX 語法（行內 \`$...$\`、獨立區塊 \`$$...$$\`），分數請使用 \`\\frac{分子}{分母}\`，組合數請使用 \`\\binom{n}{k}\`，嚴禁輸出裸露的 \`binom{}\` 或純文字算式。
4. 每個重點請標注對應來源，例如 [來源 1]。`;

  const userPrompt = `${topic && topic.trim() ? `【指定主題】：${topic.trim()}\n\n` : ''}【講義內容】：\n${contextText}`;

  const aiResult = await provider.generateChatCompletion({
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    temperature: 0.3,
    maxTokens: 1800,
  });

  const noteTitle = topic && topic.trim()
    ? `${topic.trim()} - AI 學習筆記`
    : `${chunks[0].original_filename} - AI 學習筆記`;

  const insertSql = `
    INSERT INTO notes (user_id, course_id, document_id, title, content)
    VALUES ($1, $2, $3, $4, $5)
    RETURNING id, user_id, course_id, document_id, title, content, created_at, updated_at;
  `;
  const noteRes = await query(insertSql, [
    userId,
    courseId || null,
    documentId || null,
    noteTitle.slice(0, 255),
    aiResult.content,
  ]);

  return {
    note: noteRes.rows[0],
    citations,
    model: aiResult.model,
  };
}

/**
 * 查詢使用者的 AI 學習筆記清單
 */
export async function listStudyNotes({ userId }) {
  const sql = `
    SELECT id, user_id, course_id, document_id, title, content, created_at, updated_at
    FROM notes
    WHERE user_id = $1
    ORDER BY created_at DESC
    LIMIT 30;
  `;
  const res = await query(sql, [userId]);
  return res.rows;
}

/**
 * 刪除指定學習筆記 (多租戶隔離)
 */
export async function deleteStudyNote({ noteId, userId }) {
  const res = await query(
    'DELETE FROM notes WHERE id = $1 AND user_id = $2 RETURNING id;',
    [noteId, userId]
  );
  if (res.rowCount === 0) {
    const err = new Error('查無此學習筆記或無權限刪除');
    err.code = 'NOTE_NOT_FOUND';
    err.status = 404;
    throw err;
  }
  return { id: res.rows[0].id };
}

/**
 * 解析 AI 回傳的 5 題測驗 JSON
 */
export function parseQuizJson(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    throw new Error('AI_QUIZ_PARSE_ERROR: 測驗回應內容為空');
  }

  let cleaned = rawText.trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const startIdx = cleaned.indexOf('[');
  const endIdx = cleaned.lastIndexOf(']');
  if (startIdx !== -1 && endIdx > startIdx) {
    cleaned = cleaned.slice(startIdx, endIdx + 1);
  }

  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (e) {
    throw new Error(`AI_QUIZ_PARSE_ERROR: 無法解析測驗 JSON (${e.message})`);
  }

  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('AI_QUIZ_PARSE_ERROR: 測驗題目格式無效');
  }

  return parsed.slice(0, 5).map((q, idx) => {
    const options = Array.isArray(q.options) ? q.options.slice(0, 4).map(String) : [];
    const correctIndex = Number.isInteger(q.correctIndex) && q.correctIndex >= 0 && q.correctIndex < options.length
      ? q.correctIndex
      : 0;
    return {
      index: idx + 1,
      question: String(q.question || `第 ${idx + 1} 題`).trim(),
      options: options.length >= 2 ? options : ['A. 是', 'B. 否', 'C. 以上皆是', 'D. 以上皆非'],
      correctIndex,
      explanation: String(q.explanation || '請參閱講義相關段落。').trim(),
    };
  });
}

/**
 * 依據講義內容生成 5 題互動式隨堂測驗 (單選題)
 */
export async function generateQuiz({
  userId,
  documentId = null,
  courseId = null,
  topic = '',
  apiKey = null,
  baseUrl = null,
  model = null,
}) {
  const chunks = await resolveStudyChunks({ userId, documentId, courseId, topic, limit: 8 });
  if (chunks.length === 0) {
    const err = new Error('目前選定的範圍內尚無已解析的講義內容，請先上傳並等待解析完成');
    err.code = 'NO_CHUNKS_FOUND';
    err.status = 404;
    throw err;
  }

  const citations = formatCitationsFromChunks(chunks);
  const contextText = chunks.map((c, idx) => {
    return `[來源 ${idx + 1}] ${c.original_filename}\n${c.content}`;
  }).join('\n\n');

  const provider = resolveAiProvider({ apiKey, baseUrl, model });

  const systemPrompt = `你是一位專業的大學課程命題助教。
請「嚴格依據」下方講義內容，設計恰好 5 題繁體中文四選一單選題。
請只回傳純 JSON 陣列（不要任何額外文字或解說），格式如下：
[
  {
    "question": "題目內容？",
    "options": ["選項 A", "選項 B", "選項 C", "選項 D"],
    "correctIndex": 0,
    "explanation": "詳細解析說明為何選此答案"
  }
]`;

  const userPrompt = `${topic && topic.trim() ? `【指定主題】：${topic.trim()}\n\n` : ''}【講義內容】：\n${contextText}`;

  const aiResult = await provider.generateChatCompletion({
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    temperature: 0.3,
    maxTokens: 1800,
  });

  const questions = parseQuizJson(aiResult.content);
  return {
    questions,
    citations,
    model: aiResult.model,
  };
}
