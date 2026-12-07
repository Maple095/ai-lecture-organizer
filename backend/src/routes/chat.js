import { Router } from 'express';
import { requireAuth } from '../middlewares/auth.js';
import {
  askQuestionWithRag,
  createChatSession,
  listChatSessions,
  getChatMessages,
  saveChatMessage,
  deleteChatSession,
  generateStudyNotes,
  listStudyNotes,
  deleteStudyNote,
  generateQuiz,
} from '../services/aiService.js';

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

export default router;
