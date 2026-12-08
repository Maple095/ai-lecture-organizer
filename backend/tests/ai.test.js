import { jest } from '@jest/globals';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { AiProviderAdapter, aiProvider, resolveChatCompletionUrl, resolveGeminiModel, extractProviderErrorMessage } from '../src/ai/providerAdapter.js';
import { searchService } from '../src/services/searchService.js';
import {
  askQuestionWithRag,
  parseQuizJson,
  resolveAiProvider,
  callCompletionWithRetry,
  expandSearchQuery,
  parseFlashcardsJson,
} from '../src/services/aiService.js';
import { pool } from '../src/db/index.js';

describe('Step 7: AI RAG & Provider Adapter Tests', () => {
  let app;
  const mockUserId = 'user-ai-999';

  beforeAll(() => {
    app = createApp({
      testUser: {
        id: mockUserId,
        email: 'student_ai@test.com',
        displayName: 'AI Student',
      }
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('1. AiProviderAdapter Unit Tests', () => {
    test('should throw error if apiKey is missing', async () => {
      const adapter = new AiProviderAdapter({ apiKey: '' });
      await expect(adapter.generateChatCompletion({ messages: [] })).rejects.toThrow('MISSING_API_KEY');
    });

    test('resolveChatCompletionUrl should properly normalize Gemini and other baseUrls without 404 or double slashes', () => {
      expect(resolveChatCompletionUrl('https://generativelanguage.googleapis.com/v1beta/openai/'))
        .toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
      expect(resolveChatCompletionUrl('https://generativelanguage.googleapis.com/v1beta/openai'))
        .toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
      expect(resolveChatCompletionUrl('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'))
        .toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
      expect(resolveChatCompletionUrl('https://generativelanguage.googleapis.com/v1beta/'))
        .toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
      expect(resolveChatCompletionUrl('https://generativelanguage.googleapis.com'))
        .toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
      expect(resolveChatCompletionUrl('https://api.openai.com'))
        .toBe('https://api.openai.com/v1/chat/completions');
      expect(resolveChatCompletionUrl('https://api.openai.com/v1'))
        .toBe('https://api.openai.com/v1/chat/completions');
      expect(resolveChatCompletionUrl('https://api.groq.com'))
        .toBe('https://api.groq.com/openai/v1/chat/completions');
      expect(resolveChatCompletionUrl(''))
        .toBe('https://api.openai.com/v1/chat/completions');
    });
  });

  describe('2. RAG Retrieval & Prompt Assembly Tests', () => {
    test('should honestly report when no completed lecture chunks exist even after fallback', async () => {
      // Mock both searchChunks and getChunksByScope to return empty array
      jest.spyOn(searchService, 'searchChunks').mockResolvedValue([]);
      jest.spyOn(searchService, 'getChunksByScope').mockResolvedValue([]);

      const result = await askQuestionWithRag({
        userId: mockUserId,
        question: '請問這份講義在說什麼？',
      });

      expect(result.hasSufficientContext).toBe(false);
      expect(result.citations).toEqual([]);
      expect(result.answer).toContain('目前尚無已解析的講義內容，請先上傳檔案');
    });

    test('should fallback to leading chunks when FTS returns 0 chunks for broad summary questions', async () => {
      jest.spyOn(searchService, 'searchChunks').mockResolvedValue([]);
      const fallbackSpy = jest.spyOn(searchService, 'getChunksByScope').mockResolvedValue([
        {
          id: 'chunk-lead-1',
          document_id: 'doc-summary-1',
          chunk_index: 0,
          content: '第一章介紹雲端運算的三大服務模式：IaaS、PaaS 與 SaaS。',
          page_number: 1,
          source_location: { type: 'pdf', pageNumber: 1 },
          original_filename: 'Cloud_Ch1.pdf',
          file_extension: '.pdf',
        },
        {
          id: 'chunk-lead-2',
          document_id: 'doc-summary-1',
          chunk_index: 1,
          content: '虛擬化技術與容器化（Docker/Kubernetes）是現代雲端架構的核心基石。',
          page_number: 2,
          source_location: { type: 'pdf', pageNumber: 2 },
          original_filename: 'Cloud_Ch1.pdf',
          file_extension: '.pdf',
        },
      ]);

      jest.spyOn(aiProvider, 'generateChatCompletion').mockResolvedValue({
        content: '本篇講義主要介紹雲端運算三大服務模式（IaaS/PaaS/SaaS）與容器化架構 [來源 1][來源 2]。',
        usage: { total_tokens: 180 },
        model: 'gpt-4o-mini',
      });

      const result = await askQuestionWithRag({
        userId: mockUserId,
        question: '這篇講義在說什麼？幫我總結重點',
        documentId: 'doc-summary-1',
      });

      expect(fallbackSpy).toHaveBeenCalledWith(expect.objectContaining({
        userId: mockUserId,
        documentId: 'doc-summary-1',
        limit: 8,
      }));
      expect(result.hasSufficientContext).toBe(true);
      expect(result.citations).toHaveLength(2);
      expect(result.answer).toContain('雲端運算');
    });

    test('should assemble context and return answer with citations when chunks match', async () => {
      const mockChunks = [
        {
          id: 'chunk-db-1',
          document_id: 'doc-db',
          chunk_index: 0,
          content: '第一正規化 (1NF) 要求每個儲存格不可再分割，必須為原子值。',
          source_location: { type: 'pdf', pageNumber: 5 },
          original_filename: 'Database_Concepts.pdf',
        }
      ];

      jest.spyOn(searchService, 'searchChunks').mockResolvedValue(mockChunks);
      jest.spyOn(aiProvider, 'generateChatCompletion').mockResolvedValue({
        content: '第一正規化 (1NF) 的核心定義在於每個儲存格資料必須具備原子性 [來源 1]。',
        usage: { total_tokens: 150 },
        model: 'gpt-4o-mini',
      });

      const result = await askQuestionWithRag({
        userId: mockUserId,
        question: '何謂第一正規化？',
      });

      expect(result.hasSufficientContext).toBe(true);
      expect(result.answer).toContain('[來源 1]');
      expect(result.citations.length).toBe(1);
      expect(result.citations[0].filename).toBe('Database_Concepts.pdf');
      expect(result.citations[0].sourceLocation.pageNumber).toBe(5);
    });
  });

  describe('3. Chat Endpoints HTTP Tests', () => {
    test('POST /api/chat/ask without auth should return 401', async () => {
      const unauthApp = createApp();
      const res = await request(unauthApp)
        .post('/api/chat/ask')
        .send({ question: '測試問題' });

      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    test('POST /api/chat/ask with valid session should return RAG answer', async () => {
      jest.spyOn(searchService, 'searchChunks').mockResolvedValue([
        {
          id: 'c-1',
          document_id: 'd-1',
          chunk_index: 0,
          content: '資料結構中的二元樹是層次結構。',
          source_location: { type: 'docx', paragraphIndex: 3 },
          original_filename: 'DataStructures.docx',
        }
      ]);

      jest.spyOn(aiProvider, 'generateChatCompletion').mockResolvedValue({
        content: '二元樹是一種具有樹狀階層的非線性資料結構 [來源 1]。',
        usage: {},
        model: 'gpt-4o-mini',
      });

      const res = await request(app)
        .post('/api/chat/ask')
        .send({ question: '什麼是二元樹？' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.answer).toContain('二元樹');
      expect(res.body.data.citations.length).toBe(1);
      expect(res.body.data.citations[0].filename).toBe('DataStructures.docx');
    });

    test('POST /api/chat/ask with custom apiKey should instantiate custom provider and return answer', async () => {
      jest.spyOn(searchService, 'searchChunks').mockResolvedValue([
        {
          id: 'c-custom-1',
          document_id: 'd-custom-1',
          chunk_index: 0,
          content: '作業系統的核心包含行程排班與記憶體管理。',
          source_location: { type: 'pdf', pageNumber: 2 },
          original_filename: 'OS_Concepts.pdf',
        }
      ]);

      const spyCustomGenerate = jest.spyOn(AiProviderAdapter.prototype, 'generateChatCompletion').mockResolvedValue({
        content: '行程排班是作業系統核心的關鍵模組 [來源 1]。',
        usage: {},
        model: 'deepseek-chat',
      });

      const res = await request(app)
        .post('/api/chat/ask')
        .send({
          question: '行程排班的作用是什麼？',
          apiKey: 'sk-custom-test-key-12345',
          baseUrl: 'https://api.deepseek.com/v1',
          model: 'deepseek-chat',
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.answer).toContain('行程排班');
      expect(res.body.data.model).toBe('deepseek-chat');
      expect(spyCustomGenerate).toHaveBeenCalled();
    });

    test('POST /api/chat/ask should pass courseId and documentId scope and include citation pageNumber', async () => {
      const searchSpy = jest.spyOn(searchService, 'searchChunks').mockResolvedValue([
        {
          id: 'c-scope-1',
          document_id: 'doc-scope-1',
          chunk_index: 1,
          content: 'Deadlock prevention requires breaking one of the four Coffman conditions.',
          page_number: 12,
          file_extension: '.pdf',
          source_location: { type: 'pdf', pageNumber: 12 },
          original_filename: 'OS_Ch6.pdf',
        }
      ]);

      jest.spyOn(aiProvider, 'generateChatCompletion').mockResolvedValue({
        content: '避免死結需破壞四個必要條件之一 [來源 1]。',
        usage: {},
        model: 'gpt-4o-mini',
      });

      const res = await request(app)
        .post('/api/chat/ask')
        .send({
          question: '如何避免死結？',
          courseId: 'course-os-1',
          documentId: 'doc-scope-1',
        });

      expect(res.status).toBe(200);
      expect(searchSpy).toHaveBeenCalledWith(expect.objectContaining({
        userId: mockUserId,
        courseId: 'course-os-1',
        documentId: 'doc-scope-1',
      }));
      expect(res.body.data.citations[0]).toMatchObject({
        citationIndex: 1,
        documentId: 'doc-scope-1',
        pageNumber: 12,
        fileExtension: '.pdf',
      });
    });
  });

  describe('4. Module 5: Chat Persistence, Study Notes & 5-Question Quiz Tests', () => {
    test('parseQuizJson should strip markdown fences and parse up to 5 questions', () => {
      const raw = '```json\n' + JSON.stringify([
        { question: 'Q1?', options: ['A', 'B', 'C', 'D'], correctIndex: 1, explanation: 'Because B' },
        { question: 'Q2?', options: ['A', 'B', 'C', 'D'], correctIndex: 0, explanation: 'Because A' },
      ]) + '\n```';

      const parsed = parseQuizJson(raw);
      expect(parsed).toHaveLength(2);
      expect(parsed[0]).toMatchObject({
        index: 1,
        question: 'Q1?',
        correctIndex: 1,
        explanation: 'Because B',
      });
    });

    test('DELETE /api/chat/sessions/:sessionId should enforce ownership and delete session', async () => {
      jest.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
        if (typeof sql === 'string' && sql.includes('DELETE FROM chat_sessions')) {
          expect(params).toEqual(['sess-1', mockUserId]);
          return { rowCount: 1, rows: [{ id: 'sess-1' }] };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(app).delete('/api/chat/sessions/sess-1');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.id).toBe('sess-1');
    });

    test('POST /api/chat/sessions/:sessionId/messages should persist user & assistant messages with citations', async () => {
      jest.spyOn(searchService, 'searchChunks').mockResolvedValue([
        {
          id: 'c-sess-1',
          document_id: 'd-sess-1',
          chunk_index: 0,
          content: 'TCP 三向交握包含 SYN, SYN-ACK, ACK 三步驟。',
          page_number: 4,
          file_extension: '.pdf',
          source_location: { type: 'pdf', pageNumber: 4 },
          original_filename: 'Network.pdf',
        },
      ]);
      jest.spyOn(aiProvider, 'generateChatCompletion').mockResolvedValue({
        content: 'TCP 三向交握由 SYN、SYN-ACK 與 ACK 組成 [來源 1]。',
        usage: {},
        model: 'gpt-4o-mini',
      });
      jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
        if (typeof sql === 'string' && sql.includes('FROM chat_sessions WHERE id = $1')) {
          return { rowCount: 1, rows: [{ id: 'sess-1' }] };
        }
        if (typeof sql === 'string' && sql.includes('INSERT INTO chat_messages')) {
          return {
            rowCount: 1,
            rows: [{ id: 'msg-1', session_id: 'sess-1', role: 'assistant', content: 'TCP 三向交握由 SYN、SYN-ACK 與 ACK 組成 [來源 1]。' }],
          };
        }
        return { rowCount: 1, rows: [] };
      });

      const res = await request(app)
        .post('/api/chat/sessions/sess-1/messages')
        .send({ content: '什麼是 TCP 三向交握？', documentId: 'd-sess-1' });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.answer).toContain('TCP 三向交握');
      expect(res.body.data.citations).toHaveLength(1);
    });

    test('POST /api/chat/study-notes should generate and persist Markdown study notes', async () => {
      jest.spyOn(searchService, 'getChunksByScope').mockResolvedValue([
        {
          id: 'c-note-1',
          document_id: 'd-note-1',
          chunk_index: 0,
          content: '快速排序法平均時間複雜度為 O(n log n)。',
          page_number: 8,
          file_extension: '.pdf',
          source_location: { type: 'pdf', pageNumber: 8 },
          original_filename: 'Algorithms.pdf',
        },
      ]);
      jest.spyOn(aiProvider, 'generateChatCompletion').mockResolvedValue({
        content: '## 核心概念\n- 快速排序法平均時間複雜度為 $O(n \\log n)$ [來源 1]。',
        usage: {},
        model: 'gpt-4o-mini',
      });
      jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
        if (typeof sql === 'string' && sql.includes('INSERT INTO notes')) {
          return {
            rowCount: 1,
            rows: [{
              id: 'note-1',
              user_id: mockUserId,
              title: 'Algorithms.pdf - AI 學習筆記',
              content: '## 核心概念\n- 快速排序法平均時間複雜度為 $O(n \\log n)$ [來源 1]。',
            }],
          };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(app)
        .post('/api/chat/study-notes')
        .send({ documentId: 'd-note-1' });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.note.title).toContain('AI 學習筆記');
      expect(res.body.data.citations).toHaveLength(1);
    });

    test('POST /api/chat/quiz should generate 5 interactive multiple-choice questions', async () => {
      jest.spyOn(searchService, 'getChunksByScope').mockResolvedValue([
        {
          id: 'c-quiz-1',
          document_id: 'd-quiz-1',
          chunk_index: 0,
          content: 'HTTP 是無狀態協定，預設使用 TCP 80 埠。',
          page_number: 2,
          file_extension: '.pdf',
          source_location: { type: 'pdf', pageNumber: 2 },
          original_filename: 'Web.pdf',
        },
      ]);

      const fiveQuestions = Array.from({ length: 5 }, (_, i) => ({
        question: `問題 ${i + 1}？`,
        options: ['選項 A', '選項 B', '選項 C', '選項 D'],
        correctIndex: i % 4,
        explanation: `解析 ${i + 1}`,
      }));

      jest.spyOn(aiProvider, 'generateChatCompletion').mockResolvedValue({
        content: JSON.stringify(fiveQuestions),
        usage: {},
        model: 'gpt-4o-mini',
      });

      const res = await request(app)
        .post('/api/chat/quiz')
        .send({ documentId: 'd-quiz-1' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.questions).toHaveLength(5);
      expect(res.body.data.questions[0].options).toHaveLength(4);
    });

    test('resolveAiProvider should fallback to DEFAULT_AI_* env vars when frontend apiKey is omitted', () => {
      const prevKey = process.env.DEFAULT_AI_API_KEY;
      const prevBase = process.env.DEFAULT_AI_BASE_URL;
      const prevModel = process.env.DEFAULT_AI_MODEL;

      try {
        process.env.DEFAULT_AI_API_KEY = 'gsk-default-server-key';
        process.env.DEFAULT_AI_BASE_URL = 'https://api.groq.com/openai/v1';
        process.env.DEFAULT_AI_MODEL = 'openai/gpt-oss-120b';

        const fallbackProvider = resolveAiProvider({ apiKey: '' });
        expect(fallbackProvider.apiKey).toBe('gsk-default-server-key');
        expect(fallbackProvider.baseUrl).toBe('https://api.groq.com/openai/v1');
        expect(fallbackProvider.model).toBe('openai/gpt-oss-120b');

        const customProvider = resolveAiProvider({
          apiKey: 'AIza-custom-user-key',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
          model: 'gemini-2.5-flash',
        });
        expect(customProvider.apiKey).toBe('AIza-custom-user-key');
        expect(customProvider.baseUrl).toBe('https://generativelanguage.googleapis.com/v1beta/openai/');
        expect(customProvider.model).toBe('gemini-2.5-flash');
      } finally {
        if (prevKey === undefined) delete process.env.DEFAULT_AI_API_KEY;
        else process.env.DEFAULT_AI_API_KEY = prevKey;
        if (prevBase === undefined) delete process.env.DEFAULT_AI_BASE_URL;
        else process.env.DEFAULT_AI_BASE_URL = prevBase;
        if (prevModel === undefined) delete process.env.DEFAULT_AI_MODEL;
        else process.env.DEFAULT_AI_MODEL = prevModel;
      }
    });

    test('callCompletionWithRetry should retry on HTTP 503/429 and fallback between Gemini flash models', async () => {
      const delays = [];
      const sleepFn = async (ms) => { delays.push(ms); };

      // 1. 重試兩次後成功
      let attempt = 0;
      const retryProvider = {
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        generateChatCompletion: jest.fn(async () => {
          attempt += 1;
          if (attempt <= 2) {
            const e = new Error('HTTP 503 Service Unavailable');
            e.status = 503;
            throw e;
          }
          return { content: 'Recovered OK', usage: {}, model: 'gpt-4o-mini' };
        }),
      };

      const res1 = await callCompletionWithRetry(retryProvider, { messages: [] }, { sleepFn });
      expect(res1.content).toBe('Recovered OK');
      expect(delays).toEqual([1500, 3000]);

      // 2. Gemini 3.8 Flash 連續 503 -> 自動降級為 gemini-3.5-flash-lite
      const geminiProvider = {
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
        model: 'gemini-3.8-flash',
        generateChatCompletion: jest.fn(async (p) => {
          if (!p.modelOverride) {
            const e = new Error('HTTP 503 Model Overloaded');
            e.status = 503;
            throw e;
          }
          return { content: 'Fallback OK', usage: {}, model: p.modelOverride };
        }),
      };

      const res2 = await callCompletionWithRetry(geminiProvider, { messages: [] }, { retryDelays: [1, 1], sleepFn });
      expect(res2.content).toBe('Fallback OK');
      expect(res2.model).toBe('gemini-3.5-flash-lite');
    });

    test('expandSearchQuery should expand keywords and fallback silently on error', async () => {
      const okProvider = {
        apiKey: 'k1',
        generateChatCompletion: jest.fn().mockResolvedValue({ content: '正規化 1NF 關聯式資料庫' }),
      };
      const expanded = await expandSearchQuery(okProvider, '什麼是第一正規化');
      expect(expanded).toContain('什麼是第一正規化');
      expect(expanded).toContain('1NF');

      const failProvider = {
        apiKey: 'k1',
        generateChatCompletion: jest.fn().mockRejectedValue(new Error('timeout')),
      };
      const fallback = await expandSearchQuery(failProvider, '原始問題');
      expect(fallback).toBe('原始問題');
    });

    test('POST /api/chat/ask/stream should emit SSE sources, chunk, and done events', async () => {
      jest.spyOn(searchService, 'searchChunks').mockResolvedValue([
        {
          id: 'c-sse-1',
          document_id: 'd-sse-1',
          chunk_index: 0,
          content: 'SSE 串流允許伺服器單向推送事件。',
          page_number: 3,
          file_extension: '.pdf',
          source_location: { type: 'pdf', pageNumber: 3 },
          original_filename: 'WebStream.pdf',
        },
      ]);
      jest.spyOn(aiProvider, 'generateChatCompletionStream').mockImplementation(async function* () {
        yield { text: 'SSE ', model: 'gpt-4o-mini' };
        yield { text: '串流回答。', model: 'gpt-4o-mini' };
      });
      jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
        if (typeof sql === 'string' && sql.includes('INSERT INTO chat_sessions')) {
          return { rowCount: 1, rows: [{ id: 'sse-sess-1', title: 'SSE 測試' }] };
        }
        if (typeof sql === 'string' && sql.includes('FROM chat_sessions WHERE id = $1')) {
          return { rowCount: 1, rows: [{ id: 'sse-sess-1' }] };
        }
        if (typeof sql === 'string' && sql.includes('INSERT INTO chat_messages')) {
          return { rowCount: 1, rows: [{ id: 'sse-msg-1' }] };
        }
        return { rowCount: 1, rows: [] };
      });

      const res = await request(app)
        .post('/api/chat/ask/stream')
        .send({ question: '什麼是 SSE？' });

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/event-stream');
      expect(res.text).toContain('event: sources');
      expect(res.text).toContain('event: chunk');
      expect(res.text).toContain('event: done');
      expect(res.text).toContain('sse-sess-1');
    });

    test('POST /api/chat/flashcards should generate flashcards with sourceDoc and pageNumber', async () => {
      jest.spyOn(searchService, 'getChunksByScope').mockResolvedValue([
        {
          id: 'c-fc-1',
          document_id: 'd-fc-1',
          chunk_index: 0,
          content: '雜湊表平均查詢時間複雜度為 O(1)。',
          page_number: 9,
          file_extension: '.pdf',
          source_location: { type: 'pdf', pageNumber: 9 },
          original_filename: 'Algo_Hash.pdf',
        },
      ]);
      jest.spyOn(aiProvider, 'generateChatCompletion').mockResolvedValue({
        content: JSON.stringify([
          { front: 'Hash Table 平均查詢複雜度', back: '$O(1)$', sourceDoc: 'Algo_Hash.pdf', pageNumber: 9 },
        ]),
        usage: {},
        model: 'gpt-4o-mini',
      });

      const res = await request(app)
        .post('/api/chat/flashcards')
        .send({ documentIds: ['d-fc-1'], count: 4 });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.flashcards).toHaveLength(1);
      expect(res.body.data.flashcards[0]).toMatchObject({
        front: 'Hash Table 平均查詢複雜度',
        back: '$O(1)$',
        sourceDoc: 'Algo_Hash.pdf',
        pageNumber: 9,
      });
      expect(parseFlashcardsJson('[{"front":"A","back":"B"}]', [], 1)[0].front).toBe('A');
    });
  });
});
