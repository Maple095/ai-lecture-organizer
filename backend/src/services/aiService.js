import { v4 as uuidv4 } from 'uuid';
import { query } from '../db/index.js';
import { config } from '../config/index.js';
import { searchService } from './searchService.js';
import { aiProvider, AiProviderAdapter, resolveChatCompletionUrl } from '../ai/providerAdapter.js';
import { isSafeExternalUrl } from '../utils/urlSafety.js';
import { hybridSearchChunks } from './embeddingService.js';

const DEFAULT_RETRY_DELAYS_MS = [1500, 3000];

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getHttpStatusFromError(err) {
  if (!err) return null;
  if (typeof err.status === 'number') return err.status;
  const match = String(err.message || '').match(/\bHTTP\s+(429|503)\b/);
  return match ? parseInt(match[1], 10) : null;
}

function getGeminiFallbackModel(provider) {
  const endpoint = resolveChatCompletionUrl(provider?.baseUrl || '');
  if (!endpoint.includes('generativelanguage.googleapis.com')) return null;
  const m = (provider?.model || '').trim().replace(/^models\//, '');
  if (m === 'gemini-3.8-flash') return 'gemini-3.5-flash-lite';
  if (m === 'gemini-3.5-flash-lite') return 'gemini-3.8-flash';
  return null;
}

/**
 * 帶指數退避重試 (503 / 429: 1.5s -> 3s) 與 Gemini 雙模型互備之 LLM 呼叫
 */
export async function callCompletionWithRetry(provider, params, options = {}) {
  const retryDelays = Array.isArray(options.retryDelays) ? options.retryDelays : DEFAULT_RETRY_DELAYS_MS;
  const sleep = typeof options.sleepFn === 'function' ? options.sleepFn : defaultSleep;

  let lastError;
  for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
    try {
      return await provider.generateChatCompletion(params);
    } catch (err) {
      lastError = err;
      const status = getHttpStatusFromError(err);
      if ((status === 503 || status === 429) && attempt < retryDelays.length) {
        const delayMs = retryDelays[attempt];
        console.warn(`[AI Retry] HTTP ${status} encountered (attempt ${attempt + 1}), retrying in ${delayMs}ms...`);
        await sleep(delayMs);
        continue;
      }
      break;
    }
  }

  if (getHttpStatusFromError(lastError) === 503) {
    const fallbackModel = getGeminiFallbackModel(provider);
    if (fallbackModel) {
      console.warn(`[AI Fallback] Gemini HTTP 503 persisted on ${provider.model}; switching to fallback model ${fallbackModel}`);
      return await provider.generateChatCompletion({ ...params, modelOverride: fallbackModel });
    }
  }

  throw lastError;
}

/**
 * 帶退避重試與雙模型互備之串流生成器
 */
export async function* streamCompletionWithRetry(provider, params, options = {}) {
  const retryDelays = Array.isArray(options.retryDelays) ? options.retryDelays : DEFAULT_RETRY_DELAYS_MS;
  const sleep = typeof options.sleepFn === 'function' ? options.sleepFn : defaultSleep;

  let lastError;
  for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
    let yieldedAny = false;
    try {
      for await (const chunk of provider.generateChatCompletionStream(params)) {
        yieldedAny = true;
        yield chunk;
      }
      return;
    } catch (err) {
      lastError = err;
      const status = getHttpStatusFromError(err);
      if (!yieldedAny && (status === 503 || status === 429) && attempt < retryDelays.length) {
        const delayMs = retryDelays[attempt];
        console.warn(`[AI Stream Retry] HTTP ${status} encountered (attempt ${attempt + 1}), retrying in ${delayMs}ms...`);
        await sleep(delayMs);
        continue;
      }
      if (yieldedAny) throw err;
      break;
    }
  }

  if (getHttpStatusFromError(lastError) === 503) {
    const fallbackModel = getGeminiFallbackModel(provider);
    if (fallbackModel) {
      console.warn(`[AI Stream Fallback] Gemini HTTP 503 persisted on ${provider.model}; switching to ${fallbackModel}`);
      for await (const chunk of provider.generateChatCompletionStream({ ...params, modelOverride: fallbackModel })) {
        yield chunk;
      }
      return;
    }
  }

  throw lastError;
}

/**
 * RAG 語意同義關鍵字擴展 (3 秒超時保護，失敗或無金鑰則靜默回退原始問題)
 */
export async function expandSearchQuery(provider, question, timeoutMs = 3000) {
  if (!question || !question.trim()) return '';
  if (!provider || !provider.apiKey) return question.trim();

  try {
    const timerPromise = new Promise((_, reject) => {
      setTimeout(() => reject(new Error('QUERY_EXPANSION_TIMEOUT')), timeoutMs);
    });
    const llmPromise = provider.generateChatCompletion({
      messages: [
        {
          role: 'system',
          content: '將使用者的問題改寫為 3 至 5 個核心學術關鍵字或同義詞，僅輸出以空白分隔的關鍵字，不要其他說明。',
        },
        { role: 'user', content: question.trim() },
      ],
      temperature: 0.1,
      maxTokens: 80,
      timeoutMs,
    });

    const result = await Promise.race([llmPromise, timerPromise]);
    const expanded = (result?.content || '').replace(/[\r\n]+/g, ' ').trim();
    return expanded ? `${question.trim()} ${expanded}` : question.trim();
  } catch {
    return question.trim();
  }
}

/**
 * 動態決定 AI Provider 實例：
 * 1. 前端傳入自訂 apiKey 時優先採用，且自訂 baseUrl 必須通過 SSRF 安全檢查
 * 2. 否則回退伺服器預設環境變數 (DEFAULT_AI_* -> OPENAI_* -> config.ai)
 *    ★ 使用伺服器金鑰時一律使用伺服器設定的 baseUrl，絕不採用前端傳入的 baseUrl，
 *      避免伺服器金鑰被送到攻擊者指定的網址。
 */
export function resolveAiProvider({ apiKey = null, baseUrl = null, model = null } = {}) {
  const customKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  const customBaseUrl = typeof baseUrl === 'string' ? baseUrl.trim() : '';
  const customModel = (typeof model === 'string' && model.trim()) || '';

  if (customBaseUrl && !isSafeExternalUrl(customBaseUrl)) {
    const err = new Error('不允許的 AI API 端點：僅支援 https 的公開網址');
    err.code = 'INVALID_AI_BASE_URL';
    err.status = 400;
    throw err;
  }

  if (customKey) {
    return new AiProviderAdapter({
      apiKey: customKey,
      baseUrl: customBaseUrl || process.env.DEFAULT_AI_BASE_URL || process.env.OPENAI_BASE_URL || config.ai.baseUrl,
      model: customModel || process.env.DEFAULT_AI_MODEL || process.env.OPENAI_MODEL || config.ai.model,
    });
  }

  const envApiKey = (process.env.DEFAULT_AI_API_KEY || process.env.OPENAI_API_KEY || config.ai.apiKey || '').trim();
  const envBaseUrl = (process.env.DEFAULT_AI_BASE_URL || process.env.OPENAI_BASE_URL || config.ai.baseUrl || '').trim();
  const envModel = (process.env.DEFAULT_AI_MODEL || process.env.OPENAI_MODEL || config.ai.model || '').trim();

  if (envApiKey) {
    return new AiProviderAdapter({
      apiKey: envApiKey,
      baseUrl: envBaseUrl,
      model: customModel || envModel,
    });
  }

  return aiProvider;
}

function buildRagPrompts(chunks, question) {
  const contextText = chunks.map((c, idx) => {
    const pageNum = c.page_number ?? c.source_location?.pageNumber ?? c.source_location?.slideNumber ?? null;
    const pageHint = pageNum ? ` (第 ${pageNum} 頁)` : '';
    return `[來源 ${idx + 1}] 檔案: ${c.original_filename}${pageHint}\n內容: ${c.content}`;
  }).join('\n\n');

  const systemPrompt = `你是一位專業且嚴謹的大學課程助教。
請「嚴格依據」下方提供的【參考講義片段】回答使用者的問題。
規則：
1. 你的回答必須完全基於提供的參考講義內容，嚴禁自行編造或引入未提及的事實。
2. 在回答每項重點或陳述時，請在句末精確引用對應的來源標記，一律使用半形 \`[來源 1]\` 格式直接附在句末（禁止寫「（見【來源 1】與【來源 2】）」或全形括號等冗長文字）。
3. 若參考講義中的內容不足以完整回答該問題，請明確說明講義僅涵蓋哪些部分，不可胡亂推測。
4. 使用繁體中文親切、條理分明地回覆。
5. 數學與科學公式排版規範：
   - 所有數學公式、統計機率式、上下標（如 $X_i$、$P(T=10)$、$2^n$）與化學式（如 $H_2O$），一律使用標準 LaTeX 語法包裹：行內公式使用單錢字號 \`$ ... $\`，獨立一行的重要算式使用雙錢字號 \`$$ ... $$\`。
   - 所有不等號與比較符號一律使用標準 LaTeX（\`\\neq\`、\`\\leq\`、\`\\geq\`、\`\\approx\`），嚴禁輸出程式語言寫法（如 \`/=\`、\`!=\`、\`<=\`、\`>=\`）。
   - 分數必須使用 \`\\frac{分子}{分母}\`，組合數必須使用 \`\\binom{n}{k}\`，嚴禁輸出裸露未包裹的 \`binom{}\`、\`frac{}\` 或純文字算式。`;

  const userPrompt = `【參考講義片段】：
${contextText}

【學生提問】：
${question}`;

  return { systemPrompt, userPrompt };
}

export async function retrieveRagContext({
  userId,
  question,
  documentId = null,
  documentIds = null,
  courseId = null,
  provider = null,
}) {
  const activeProvider = provider || aiProvider;
  const searchQueryStr = await expandSearchQuery(activeProvider, question);

  // 1. 檢索相關講義 Chunks (支援單一/多講義或單一課程範圍，嚴格多租戶隔離)
  //    有啟用語意搜尋時用混合搜尋（全文 + pgvector），否則只用全文檢索
  const scope = {
    userId,
    courseId: courseId || null,
    documentId: documentId || null,
    documentIds: Array.isArray(documentIds) ? documentIds : null,
    limit: 8,
  };
  let { items: chunks } = await hybridSearchChunks(
    { ...scope, queryStr: searchQueryStr, mode: 'or' },
    {
      keywordSearch: (p) => searchService.searchChunks(p),
      // 語意向量用原始問題（擴充後的關鍵字串對向量搜尋沒有幫助）
      semanticQuery: question,
    }
  );

  // 2. 退回機制 (Broad-Query Fallback)：若全文檢索回傳 0 筆，改依 chunk_index 由小到大撈取前 8 個已解析段落
  if (chunks.length === 0) {
    chunks = await searchService.getChunksByScope({
      userId,
      courseId: courseId || null,
      documentId: documentId || null,
      documentIds: Array.isArray(documentIds) ? documentIds : null,
      limit: 8,
    });
    if (chunks.length > 0) {
      console.log(`[RAG Service] FTS returned 0 chunks; fallback retrieved ${chunks.length} leading chunks for broad query`);
    }
  }

  return {
    chunks,
    citations: formatCitationsFromChunks(chunks),
  };
}

/**
 * 執行基於檢索內容的 RAG 智慧問答
 */
export async function askQuestionWithRag({
  userId,
  question,
  documentId = null,
  documentIds = null,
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

  const provider = resolveAiProvider({ apiKey, baseUrl, model });
  const { chunks, citations } = await retrieveRagContext({
    userId,
    question,
    documentId,
    documentIds,
    courseId,
    provider,
  });

  // 3. 只有在選定範圍內完全沒有任何已解析且非空的講義段落時，才回覆尚無講義
  if (chunks.length === 0) {
    return {
      answer: '目前尚無已解析的講義內容，請先上傳檔案。',
      citations: [],
      hasSufficientContext: false,
    };
  }

  const { systemPrompt, userPrompt } = buildRagPrompts(chunks, question);

  console.log(`[RAG Service] Invoking AI completion for question "${question.slice(0, 40)}...", retrieved ${chunks.length} chunks`);

  try {
    const aiResult = await callCompletionWithRetry(provider, {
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
 * 串流執行 RAG 問答 (供 /api/chat/ask/stream SSE 使用)
 */
export async function* streamQuestionWithRag({
  userId,
  question,
  documentId = null,
  documentIds = null,
  courseId = null,
  apiKey = null,
  baseUrl = null,
  model = null,
}) {
  if (!question || !question.trim()) {
    const err = new Error('請輸入欲提問的問題');
    err.code = 'EMPTY_QUESTION';
    err.status = 400;
    throw err;
  }

  const provider = resolveAiProvider({ apiKey, baseUrl, model });
  const { chunks, citations } = await retrieveRagContext({
    userId,
    question,
    documentId,
    documentIds,
    courseId,
    provider,
  });

  yield { type: 'sources', citations, hasSufficientContext: chunks.length > 0 };

  if (chunks.length === 0) {
    yield { type: 'chunk', text: '目前尚無已解析的講義內容，請先上傳檔案。', model: null };
    return;
  }

  const { systemPrompt, userPrompt } = buildRagPrompts(chunks, question);
  for await (const delta of streamCompletionWithRetry(provider, {
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    temperature: 0.2,
  })) {
    yield { type: 'chunk', text: delta.text, model: delta.model };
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

async function resolveStudyChunks({ userId, documentId = null, documentIds = null, courseId = null, topic = '', limit = 8 }) {
  const cleanTopic = typeof topic === 'string' ? topic.trim() : '';
  let chunks = [];
  if (cleanTopic) {
    chunks = await searchService.searchChunks({
      userId,
      queryStr: cleanTopic,
      mode: 'or',
      courseId: courseId || null,
      documentId: documentId || null,
      documentIds: Array.isArray(documentIds) ? documentIds : null,
      limit,
    });
  }
  if (chunks.length === 0) {
    chunks = await searchService.getChunksByScope({
      userId,
      courseId: courseId || null,
      documentId: documentId || null,
      documentIds: Array.isArray(documentIds) ? documentIds : null,
      limit,
    });
  }
  return chunks;
}

export function formatCitationsFromChunks(chunks) {
  return chunks.map((c, idx) => ({
    citationIndex: idx + 1,
    chunkId: c.id,
    documentId: c.document_id,
    filename: c.original_filename,
    fileExtension: c.file_extension || null,
    pageNumber: c.page_number ?? c.source_location?.pageNumber ?? c.source_location?.slideNumber ?? null,
    sourceLocation: c.source_location,
    snippet: c.content.slice(0, 220),
    // 完整段落（上限 2000 字），讓前端可以找出 AI 實際引用的句子並精確標亮
    content: c.content.slice(0, 2000),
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
3. 數學與科學公式排版規範：所有數學公式、統計機率式、上下標（如 $X_i$、$P(T=10)$、$2^n$）與化學式，一律使用標準 LaTeX 語法（行內 \`$...$\`、獨立區塊 \`$$...$$\`）；所有不等號與比較符號一律使用 \`\\neq\`、\`\\leq\`、\`\\geq\`、\`\\approx\`（嚴禁輸出 \`/=\`、\`!=\`、\`<=\`、\`>=\`），分數請使用 \`\\frac{分子}{分母}\`，組合數請使用 \`\\binom{n}{k}\`，嚴禁輸出裸露的 \`binom{}\` 或純文字算式。
4. 每個重點請標注對應來源，例如 [來源 1]。`;

  const userPrompt = `${topic && topic.trim() ? `【指定主題】：${topic.trim()}\n\n` : ''}【講義內容】：\n${contextText}`;

  const aiResult = await callCompletionWithRetry(provider, {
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
    INSERT INTO notes (user_id, course_id, document_id, title, content, sources_json)
    VALUES ($1, $2, $3, $4, $5, $6::jsonb)
    RETURNING id, user_id, course_id, document_id, title, content,
              COALESCE(sources_json, '[]'::jsonb) AS sources,
              created_at, updated_at;
  `;
  const noteRes = await query(insertSql, [
    userId,
    courseId || null,
    documentId || null,
    noteTitle.slice(0, 255),
    aiResult.content,
    JSON.stringify(citations),
  ]);

  const savedNote = noteRes.rows[0] || {};
  if (!Array.isArray(savedNote.sources)) {
    savedNote.sources = citations;
  }

  return {
    note: savedNote,
    citations,
    model: aiResult.model,
  };
}

/**
 * 直接將指定內容保存至 notes 資料表（供對話「存為筆記」使用）
 */
export async function saveStudyNote({ userId, title, content, documentId = null, courseId = null, sources = [] }) {
  const cleanTitle = (typeof title === 'string' && title.trim()) ? title.trim().slice(0, 255) : 'AI 問答精選筆記';
  const cleanContent = typeof content === 'string' ? content.trim() : '';
  if (!cleanContent) {
    const err = new Error('筆記內容不可為空');
    err.code = 'EMPTY_NOTE_CONTENT';
    err.status = 400;
    throw err;
  }

  const safeSources = Array.isArray(sources) ? sources : [];
  const sql = `
    INSERT INTO notes (user_id, course_id, document_id, title, content, sources_json)
    VALUES ($1, $2, $3, $4, $5, $6::jsonb)
    RETURNING id, user_id, course_id, document_id, title, content,
              COALESCE(sources_json, '[]'::jsonb) AS sources,
              created_at, updated_at;
  `;
  const res = await query(sql, [userId, courseId || null, documentId || null, cleanTitle, cleanContent, JSON.stringify(safeSources)]);
  return res.rows[0];
}

/**
 * 查詢使用者的 AI 學習筆記清單
 */
export async function listStudyNotes({ userId }) {
  const sql = `
    SELECT id, user_id, course_id, document_id, title, content,
           COALESCE(sources_json, '[]'::jsonb) AS sources,
           created_at, updated_at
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

  const aiResult = await callCompletionWithRetry(provider, {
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

/**
 * 解析 AI 回傳的翻面記憶卡 JSON 陣列
 */
export function parseFlashcardsJson(rawText, citations = [], count = 8) {
  if (!rawText || typeof rawText !== 'string') {
    throw new Error('AI_FLASHCARDS_PARSE_ERROR: 記憶卡回應內容為空');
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
    throw new Error(`AI_FLASHCARDS_PARSE_ERROR: 無法解析記憶卡 JSON (${e.message})`);
  }

  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('AI_FLASHCARDS_PARSE_ERROR: 記憶卡格式無效');
  }

  const maxCards = Math.min(20, Math.max(1, parseInt(count, 10) || 8));
  const fallbackSource = citations[0] || {};

  return parsed.slice(0, maxCards).map((card, idx) => ({
    index: idx + 1,
    front: String(card.front || `重點概念 ${idx + 1}`).trim(),
    back: String(card.back || '').trim(),
    sourceDoc: String(card.sourceDoc || fallbackSource.filename || '講義內容').trim(),
    pageNumber: Number.isInteger(card.pageNumber)
      ? card.pageNumber
      : (fallbackSource.pageNumber ?? null),
  }));
}

/**
 * 依據講義內容生成翻面學習記憶卡 (Flashcards)
 */
export async function generateFlashcards({
  userId,
  courseId = null,
  documentId = null,
  documentIds = null,
  topic = '',
  count = 8,
  apiKey = null,
  baseUrl = null,
  model = null,
}) {
  const safeCount = Math.min(20, Math.max(1, parseInt(count, 10) || 8));
  const chunks = await resolveStudyChunks({ userId, documentId, documentIds, courseId, topic, limit: 10 });
  if (chunks.length === 0) {
    const err = new Error('目前選定的範圍內尚無已解析的講義內容，請先上傳並等待解析完成');
    err.code = 'NO_CHUNKS_FOUND';
    err.status = 404;
    throw err;
  }

  const citations = formatCitationsFromChunks(chunks);
  const contextText = chunks.map((c, idx) => {
    const pageNum = c.page_number ?? c.source_location?.pageNumber ?? c.source_location?.slideNumber ?? null;
    return `[來源 ${idx + 1}] 檔名: ${c.original_filename}${pageNum ? ` (第 ${pageNum} 頁)` : ''}\n${c.content}`;
  }).join('\n\n');

  const provider = resolveAiProvider({ apiKey, baseUrl, model });

  const systemPrompt = `你是一位專業的大學課程助教。
請「嚴格依據」下方講義內容，設計恰好 ${safeCount} 張適合考前背誦的翻面記憶卡（Flashcards）。
請只回傳純 JSON 陣列（不要任何額外文字），格式如下：
[
  {
    "front": "核心名詞或問題",
    "back": "精簡準確的定義或解答（數學公式請用 LaTeX $...$）",
    "sourceDoc": "來源檔案名稱",
    "pageNumber": 1
  }
]`;

  const userPrompt = `${topic && topic.trim() ? `【指定主題】：${topic.trim()}\n\n` : ''}【講義內容】：\n${contextText}`;

  const aiResult = await callCompletionWithRetry(provider, {
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    temperature: 0.3,
    maxTokens: 1800,
  });

  const flashcards = parseFlashcardsJson(aiResult.content, citations, safeCount);
  return {
    flashcards,
    citations,
    model: aiResult.model,
  };
}

/* -------------------------------------------------------------------------- */
/* 一鍵生成心智圖與重點表格                                                    */
/* -------------------------------------------------------------------------- */

const MAP_MAX_DEPTH = 4;
const MAP_MAX_CHILDREN = 8;

function cleanLabel(value, max = 60) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function normalizeSourceRefs(value, citationCount) {
  const list = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
  return Array.from(new Set(
    list
      .map((v) => parseInt(String(v).replace(/[^0-9]/g, ''), 10))
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= citationCount)
  ));
}

function normalizeMindmapNode(node, depth, citationCount, counter) {
  if (!node || typeof node !== 'object') return null;
  const label = cleanLabel(node.label || node.name || node.title || node.text);
  if (!label) return null;
  counter.n += 1;
  const id = `n${counter.n}`;
  const children = depth < MAP_MAX_DEPTH && Array.isArray(node.children)
    ? node.children
      .slice(0, MAP_MAX_CHILDREN)
      .map((child) => normalizeMindmapNode(child, depth + 1, citationCount, counter))
      .filter(Boolean)
    : [];
  return {
    id,
    label,
    note: cleanLabel(node.note || node.detail || node.description || '', 120) || null,
    sources: normalizeSourceRefs(node.sources ?? node.source, citationCount),
    children,
  };
}

/**
 * 解析 AI 回傳的心智圖＋表格 JSON，並做長度、深度與來源編號的防呆
 */
export function parseStudyMapJson(rawText, citationCount = 0) {
  if (!rawText || typeof rawText !== 'string') {
    throw new Error('AI_STUDY_MAP_PARSE_ERROR: 回應內容為空');
  }
  let cleaned = rawText.trim().replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start !== -1 && end > start) cleaned = cleaned.slice(start, end + 1);

  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (e) {
    throw new Error(`AI_STUDY_MAP_PARSE_ERROR: 無法解析心智圖 JSON (${e.message})`);
  }

  const counter = { n: 0 };
  const root = normalizeMindmapNode(parsed.mindmap || parsed.root, 1, citationCount, counter);
  if (!root || root.children.length === 0) {
    throw new Error('AI_STUDY_MAP_PARSE_ERROR: 心智圖缺少內容');
  }

  const tables = (Array.isArray(parsed.tables) ? parsed.tables : [])
    .slice(0, 4)
    .map((t) => {
      const columns = (Array.isArray(t?.columns) ? t.columns : []).slice(0, 6).map((c) => cleanLabel(c, 40)).filter(Boolean);
      if (columns.length < 2) return null;
      const rows = (Array.isArray(t.rows) ? t.rows : [])
        .slice(0, 15)
        .filter(Array.isArray)
        .map((r) => columns.map((_, i) => cleanLabel(r[i] ?? '', 200)));
      if (rows.length === 0) return null;
      return {
        title: cleanLabel(t.title || '重點整理表', 60),
        columns,
        rows,
        sources: normalizeSourceRefs(t.sources, citationCount),
      };
    })
    .filter(Boolean);

  return { title: cleanLabel(parsed.title || root.label, 80), mindmap: root, tables };
}

/** 把心智圖與表格轉成 Markdown（存成學習筆記、匯出用） */
export function studyMapToMarkdown({ title, mindmap, tables }) {
  const lines = [`# ${title}`, '', '## 心智圖大綱', ''];
  const walk = (node, depth) => {
    const refs = node.sources?.length ? ` ${node.sources.map((s) => `[來源 ${s}]`).join(' ')}` : '';
    lines.push(`${'  '.repeat(depth)}- **${node.label}**${node.note ? `：${node.note}` : ''}${refs}`);
    node.children.forEach((c) => walk(c, depth + 1));
  };
  walk(mindmap, 0);
  const esc = (v) => String(v).replace(/\|/g, '\\|');
  for (const t of tables) {
    lines.push('', `## ${t.title}`, '');
    lines.push(`| ${t.columns.map(esc).join(' | ')} |`);
    lines.push(`| ${t.columns.map(() => '---').join(' | ')} |`);
    t.rows.forEach((r) => lines.push(`| ${r.map(esc).join(' | ')} |`));
    if (t.sources.length) lines.push('', t.sources.map((s) => `[來源 ${s}]`).join(' '));
  }
  return lines.join('\n');
}

/**
 * 一鍵生成心智圖與重點表格
 */
export async function generateStudyMap({
  userId,
  courseId = null,
  documentId = null,
  documentIds = null,
  topic = '',
  saveAsNote = false,
  apiKey = null,
  baseUrl = null,
  model = null,
}) {
  const chunks = await resolveStudyChunks({ userId, documentId, documentIds, courseId, topic, limit: 12 });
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
  const systemPrompt = `你是大學課程的讀書助教，要把講義整理成「心智圖」和「重點表格」幫助學生複習。
請「只根據」提供的講義片段，輸出一個 JSON 物件（不要任何其他文字），格式：
{
  "title": "整份整理的標題",
  "mindmap": {
    "label": "中心主題",
    "children": [
      { "label": "主要分支（2~8 字）", "note": "一句話說明（可省略）", "sources": [1], "children": [ ... ] }
    ]
  },
  "tables": [
    { "title": "表格標題", "columns": ["欄位1", "欄位2", "欄位3"], "rows": [["...", "...", "..."]], "sources": [1, 2] }
  ]
}
規則：
1. 心智圖 3~4 層，第一層 3~7 個分支，每個分支 2~5 個子節點；label 要短（不超過 12 個字），細節放 note。
2. sources 填對應的 [來源 N] 編號（數字陣列），讓學生能點回原文。
3. 表格 1~3 個，適合用比較表（例如 A vs B 的差異）、名詞定義表或流程步驟表；每表 2~5 欄、3~10 列。
4. 一律使用繁體中文，不可編造講義沒有的內容。`;
  const userPrompt = `${topic && topic.trim() ? `【指定主題】：${topic.trim()}\n\n` : ''}【講義內容】：\n${contextText}`;

  const aiResult = await callCompletionWithRetry(provider, {
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    temperature: 0.2,
    maxTokens: 2400,
  });

  const map = parseStudyMapJson(aiResult.content, citations.length);
  let note = null;
  if (saveAsNote) {
    const res = await query(
      `INSERT INTO notes (user_id, course_id, document_id, title, content, sources_json)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       RETURNING id, title, created_at;`,
      [userId, courseId || null, documentId || null, `${map.title} - 心智圖與表格`.slice(0, 255), studyMapToMarkdown(map), JSON.stringify(citations)]
    );
    note = res.rows[0] || null;
  }

  return { ...map, citations, note, model: aiResult.model };
}
