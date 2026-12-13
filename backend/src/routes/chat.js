import { Router } from 'express';
import { requireAuth } from '../middlewares/auth.js';
import {
  askQuestionWithRag,
  streamQuestionWithRag,
  createChatSession,
  listChatSessions,
  getChatMessages,
  saveChatMessage,
  deleteChatSession,
  generateStudyNotes,
  saveStudyNote,
  listStudyNotes,
  deleteStudyNote,
  generateQuiz,
  generateFlashcards,
} from '../services/aiService.js';
import {
  listSavedQuizzes,
  createSavedQuiz,
  updateSavedQuizScore,
  deleteSavedQuiz,
  listSavedFlashcardDecks,
  createSavedFlashcardDeck,
  updateSavedFlashcardDeck,
  deleteSavedFlashcardDeck,
} from '../services/studyPersistenceService.js';

function handleAiError(res, err, next) {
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
import { successResponse, errorResponse } from '../utils/response.js';

const router = Router();

// 所有 AI 服務強制通過身分驗證
router.use(requireAuth);

/**
 * @route POST /api/chat/ask
 * @desc 快速 RAG 提問端點 (檢索關聯講義並呼叫 AI 生成附帶引用來源之回答)
 */
router.post('/ask', async (req, res, next) => {
  try {
    const { question, documentId, courseId, apiKey, baseUrl, model } = req.body;
    const result = await askQuestionWithRag({
      userId: req.user.id,
      question,
      documentId,
      courseId,
      apiKey,
      baseUrl,
      model,
    });
    return successResponse(res, result, 200);
  } catch (err) {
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
    next(err);
  }
});

/**
 * @route POST /api/chat/ask/stream
 * @desc RAG 問答 SSE 串流端點 (sources -> chunk -> done / error)
 */
router.post('/ask/stream', async (req, res) => {
  const { question, content, sessionId: reqSessionId, documentId, documentIds, courseId, apiKey, baseUrl, model, aiConfig } = req.body || {};
  const questionText = (question || content || '').trim();

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  const sendEvent = (event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  if (!questionText) {
    sendEvent('error', { code: 'EMPTY_QUESTION', message: '請輸入欲提問的問題' });
    return res.end();
  }

  const resolvedApiKey = apiKey || aiConfig?.apiKey || null;
  const resolvedBaseUrl = baseUrl || aiConfig?.baseUrl || null;
  const resolvedModel = model || aiConfig?.model || null;

  let citations = [];
  let fullAnswer = '';
  let lastModel = resolvedModel || null;

  try {
    let activeSessionId = reqSessionId || null;
    if (!activeSessionId) {
      const createdSession = await createChatSession({
        userId: req.user.id,
        title: questionText.slice(0, 28) + (questionText.length > 28 ? '...' : ''),
        documentId: documentId || null,
      });
      activeSessionId = createdSession.id;
    }

    await saveChatMessage({
      sessionId: activeSessionId,
      userId: req.user.id,
      role: 'user',
      content: questionText,
    });

    for await (const item of streamQuestionWithRag({
      userId: req.user.id,
      question: questionText,
      documentId,
      documentIds,
      courseId,
      apiKey: resolvedApiKey,
      baseUrl: resolvedBaseUrl,
      model: resolvedModel,
    })) {
      if (item.type === 'sources') {
        citations = item.citations || [];
        sendEvent('sources', {
          citations,
          hasSufficientContext: item.hasSufficientContext,
        });
      } else if (item.type === 'chunk') {
        fullAnswer += item.text;
        if (item.model) lastModel = item.model;
        sendEvent('chunk', { text: item.text });
      }
    }

    const aiMessage = await saveChatMessage({
      sessionId: activeSessionId,
      userId: req.user.id,
      role: 'assistant',
      content: fullAnswer,
      sourceChunks: citations,
    });

    sendEvent('done', {
      sessionId: activeSessionId,
      messageId: aiMessage.id,
      model: lastModel,
    });
    return res.end();
  } catch (err) {
    sendEvent('error', {
      code: err.code || (String(err.message || '').startsWith('MISSING_API_KEY') ? 'MISSING_API_KEY' : 'STREAM_ERROR'),
      message: err.message || '串流生成失敗',
    });
    return res.end();
  }
});

/**
 * @route POST /api/chat/sessions
 * @desc 建立新對話 Session
 */
router.post('/sessions', async (req, res, next) => {
  try {
    const { title, documentId } = req.body;
    const session = await createChatSession({
      userId: req.user.id,
      title,
      documentId,
    });
    return successResponse(res, session, 201);
  } catch (err) {
    next(err);
  }
});

/**
 * @route GET /api/chat/sessions
 * @desc 取得使用者對話 Session 清單
 */
router.get('/sessions', async (req, res, next) => {
  try {
    const sessions = await listChatSessions({ userId: req.user.id });
    return successResponse(res, sessions, 200);
  } catch (err) {
    next(err);
  }
});

/**
 * @route GET /api/chat/sessions/:sessionId/messages
 * @desc 取得特定 Session 之歷史訊息
 */
router.get('/sessions/:sessionId/messages', async (req, res, next) => {
  try {
    const messages = await getChatMessages({
      sessionId: req.params.sessionId,
      userId: req.user.id,
    });
    return successResponse(res, messages, 200);
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
  }
});

/**
 * @route DELETE /api/chat/sessions/:sessionId
 * @desc 刪除指定對話 Session
 */
router.delete('/sessions/:sessionId', async (req, res, next) => {
  try {
    const result = await deleteChatSession({
      sessionId: req.params.sessionId,
      userId: req.user.id,
    });
    return successResponse(res, result, 200, '對話紀錄已刪除');
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
  }
});

/**
 * @route POST /api/chat/ask/stream
 * @desc RAG 問答 SSE 串流端點 (sources -> chunk -> done / error)
 */
router.post('/ask/stream', async (req, res) => {
  const { question, content, sessionId: reqSessionId, documentId, documentIds, courseId, apiKey, baseUrl, model, aiConfig } = req.body || {};
  const questionText = (question || content || '').trim();

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  const sendEvent = (event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  if (!questionText) {
    sendEvent('error', { code: 'EMPTY_QUESTION', message: '請輸入欲提問的問題' });
    return res.end();
  }

  const resolvedApiKey = apiKey || aiConfig?.apiKey || null;
  const resolvedBaseUrl = baseUrl || aiConfig?.baseUrl || null;
  const resolvedModel = model || aiConfig?.model || null;

  let citations = [];
  let fullAnswer = '';
  let lastModel = resolvedModel || null;

  try {
    let activeSessionId = reqSessionId || null;
    if (!activeSessionId) {
      const createdSession = await createChatSession({
        userId: req.user.id,
        title: questionText.slice(0, 28) + (questionText.length > 28 ? '...' : ''),
        documentId: documentId || null,
      });
      activeSessionId = createdSession.id;
    }

    await saveChatMessage({
      sessionId: activeSessionId,
      userId: req.user.id,
      role: 'user',
      content: questionText,
    });

    for await (const item of streamQuestionWithRag({
      userId: req.user.id,
      question: questionText,
      documentId,
      documentIds,
      courseId,
      apiKey: resolvedApiKey,
      baseUrl: resolvedBaseUrl,
      model: resolvedModel,
    })) {
      if (item.type === 'sources') {
        citations = item.citations || [];
        sendEvent('sources', {
          citations,
          hasSufficientContext: item.hasSufficientContext,
        });
      } else if (item.type === 'chunk') {
        fullAnswer += item.text;
        if (item.model) lastModel = item.model;
        sendEvent('chunk', { text: item.text });
      }
    }

    const aiMessage = await saveChatMessage({
      sessionId: activeSessionId,
      userId: req.user.id,
      role: 'assistant',
      content: fullAnswer,
      sourceChunks: citations,
    });

    sendEvent('done', {
      sessionId: activeSessionId,
      messageId: aiMessage.id,
      model: lastModel,
    });
    return res.end();
  } catch (err) {
    sendEvent('error', {
      code: err.code || (String(err.message || '').startsWith('MISSING_API_KEY') ? 'MISSING_API_KEY' : 'STREAM_ERROR'),
      message: err.message || '串流生成失敗',
    });
    return res.end();
  }
});

/**
 * @route POST /api/chat/sessions/:sessionId/messages
 * @desc 在對話中發送使用者提問，並儲存 AI 回答
 */
router.post('/sessions/:sessionId/messages', async (req, res, next) => {
  try {
    const { content, documentId, courseId, apiKey, baseUrl, model } = req.body;
    const sessionId = req.params.sessionId;

    // 1. 儲存使用者提問
    await saveChatMessage({
      sessionId,
      userId: req.user.id,
      role: 'user',
      content,
    });

    // 2. 執行 RAG 生成 AI 回答
    const ragResult = await askQuestionWithRag({
      userId: req.user.id,
      question: content,
      documentId,
      courseId,
      apiKey,
      baseUrl,
      model,
    });

    // 3. 儲存 AI 回覆
    const aiMessage = await saveChatMessage({
      sessionId,
      userId: req.user.id,
      role: 'assistant',
      content: ragResult.answer,
      sourceChunks: ragResult.citations,
    });

    return successResponse(res, {
      message: aiMessage,
      answer: ragResult.answer,
      citations: ragResult.citations,
      hasSufficientContext: ragResult.hasSufficientContext,
      model: ragResult.model,
    }, 201);
  } catch (err) {
    return handleAiError(res, err, next);
  }
});

/**
 * @route POST /api/chat/study-notes
 * @desc 一鍵生成結構化學習筆記並保存至資料庫
 */
router.post('/study-notes', async (req, res, next) => {
  try {
    const { documentId, courseId, topic, apiKey, baseUrl, model } = req.body;
    const result = await generateStudyNotes({
      userId: req.user.id,
      documentId,
      courseId,
      topic,
      apiKey,
      baseUrl,
      model,
    });
    return successResponse(res, result, 201, '學習筆記生成完成並已保存');
  } catch (err) {
    return handleAiError(res, err, next);
  }
});

/**
 * @route POST /api/chat/notes
 * @desc 直接將 AI 回覆存為學習筆記
 */
router.post('/notes', async (req, res, next) => {
  try {
    const { title, content, documentId, courseId, sources } = req.body || {};
    const note = await saveStudyNote({
      userId: req.user.id,
      title,
      content,
      documentId,
      courseId,
      sources,
    });
    return successResponse(res, { note }, 201, '已存入學習筆記');
  } catch (err) {
    return handleAiError(res, err, next);
  }
});

/**
 * @route GET /api/chat/study-notes
 * @desc 取得使用者已保存的學習筆記清單
 */
router.get('/study-notes', async (req, res, next) => {
  try {
    const notes = await listStudyNotes({ userId: req.user.id });
    return successResponse(res, { items: notes }, 200);
  } catch (err) {
    next(err);
  }
});

/**
 * @route DELETE /api/chat/study-notes/:noteId
 * @desc 刪除指定學習筆記
 */
router.delete('/study-notes/:noteId', async (req, res, next) => {
  try {
    const result = await deleteStudyNote({
      noteId: req.params.noteId,
      userId: req.user.id,
    });
    return successResponse(res, result, 200, '學習筆記已刪除');
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
  }
});

/**
 * @route POST /api/chat/quiz
 * @desc 依據講義內容生成 5 題互動式隨堂測驗
 */
router.post('/quiz', async (req, res, next) => {
  try {
    const { documentId, courseId, topic, apiKey, baseUrl, model } = req.body;
    const result = await generateQuiz({
      userId: req.user.id,
      documentId,
      courseId,
      topic,
      apiKey,
      baseUrl,
      model,
    });
    return successResponse(res, result, 200);
  } catch (err) {
    return handleAiError(res, err, next);
  }
});

/**
 * @route POST /api/chat/flashcards
 * @desc 依據講義內容生成 AI 翻面學習記憶卡
 */
router.post('/flashcards', async (req, res, next) => {
  try {
    const { courseId, documentId, documentIds, topic, count, apiKey, baseUrl, model, aiConfig } = req.body || {};
    const result = await generateFlashcards({
      userId: req.user.id,
      courseId,
      documentId,
      documentIds,
      topic,
      count,
      apiKey: apiKey || aiConfig?.apiKey,
      baseUrl: baseUrl || aiConfig?.baseUrl,
      model: model || aiConfig?.model,
    });
    return successResponse(res, result, 200);
  } catch (err) {
    return handleAiError(res, err, next);
  }
});

// ============================================================================
// 隨堂測驗與翻面記憶卡持久化 CRUD
// ============================================================================
router.get('/saved-quizzes', async (req, res, next) => {
  try {
    const items = await listSavedQuizzes({ userId: req.user.id });
    return successResponse(res, { items }, 200);
  } catch (err) {
    return handleAiError(res, err, next);
  }
});

router.post('/saved-quizzes', async (req, res, next) => {
  try {
    const { courseId, title, questions, lastScore } = req.body || {};
    const saved = await createSavedQuiz({
      userId: req.user.id,
      courseId,
      title,
      questions,
      lastScore,
    });
    return successResponse(res, saved, 201);
  } catch (err) {
    return handleAiError(res, err, next);
  }
});

router.patch('/saved-quizzes/:id', async (req, res, next) => {
  try {
    const { lastScore, userAnswers } = req.body || {};
    const updated = await updateSavedQuizScore({
      id: req.params.id,
      userId: req.user.id,
      lastScore,
      userAnswers,
    });
    return successResponse(res, updated, 200);
  } catch (err) {
    return handleAiError(res, err, next);
  }
});

router.delete('/saved-quizzes/:id', async (req, res, next) => {
  try {
    const result = await deleteSavedQuiz({ id: req.params.id, userId: req.user.id });
    return successResponse(res, result, 200);
  } catch (err) {
    return handleAiError(res, err, next);
  }
});

router.get('/saved-flashcards', async (req, res, next) => {
  try {
    const items = await listSavedFlashcardDecks({ userId: req.user.id });
    return successResponse(res, { items }, 200);
  } catch (err) {
    return handleAiError(res, err, next);
  }
});

router.post('/saved-flashcards', async (req, res, next) => {
  try {
    const { courseId, title, sourceType, cards } = req.body || {};
    const saved = await createSavedFlashcardDeck({
      userId: req.user.id,
      courseId,
      title,
      sourceType,
      cards,
    });
    return successResponse(res, saved, 201);
  } catch (err) {
    return handleAiError(res, err, next);
  }
});

router.patch('/saved-flashcards/:id', async (req, res, next) => {
  try {
    const { cards } = req.body || {};
    const updated = await updateSavedFlashcardDeck({
      id: req.params.id,
      userId: req.user.id,
      cards,
    });
    return successResponse(res, updated, 200);
  } catch (err) {
    return handleAiError(res, err, next);
  }
});

router.delete('/saved-flashcards/:id', async (req, res, next) => {
  try {
    const result = await deleteSavedFlashcardDeck({ id: req.params.id, userId: req.user.id });
    return successResponse(res, result, 200);
  } catch (err) {
    return handleAiError(res, err, next);
  }
});

export default router;
