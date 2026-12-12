import { jest } from '@jest/globals';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db/index.js';
import { searchService } from '../src/services/searchService.js';
import { AiProviderAdapter } from '../src/ai/providerAdapter.js';
import { normalizeDocCategory } from '../src/services/documentService.js';
import { extractExamQuestions } from '../src/services/heatmapService.js';
import { safeParseLLMJson } from '../src/utils/jsonHelper.js';

describe('Analytics Heatmap & Concept Graph API Tests', () => {
  const mockUserId = 'analytics-user-uuid-1';
  let authApp;
  let guestApp;

  beforeAll(() => {
    authApp = createApp({
      testUser: {
        id: mockUserId,
        email: 'analytics@test.com',
        displayName: 'Analytics Student',
      },
    });
    guestApp = createApp();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('Unauthenticated requests to /api/analytics/* are rejected with 401', async () => {
    const res = await request(guestApp).get('/api/analytics/graph');
    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });

  test('normalizeDocCategory auto-detects exam files and validates explicit category', () => {
    expect(normalizeDocCategory(undefined, '112年資料庫期中考考古題.pdf', [])).toBe('exam');
    expect(normalizeDocCategory(null, 'lecture01.pdf', ['歷屆'])).toBe('exam');
    expect(normalizeDocCategory(null, 'lecture01.pdf', ['筆記'])).toBe('lecture');
    expect(normalizeDocCategory('exam', 'notes.pdf', [])).toBe('exam');
    expect(normalizeDocCategory('lecture', '期中考.pdf', [])).toBe('lecture');
    expect(() => normalizeDocCategory('invalid_cat', 'notes.pdf', [])).toThrow();
  });

  test('extractExamQuestions splits numbered exam prompts cleanly', () => {
    const text = '1. 請說明資料庫第一正規化 (1NF) 與第二正規化 (2NF) 的差異。\n2. 什麼是 B+ Tree 索引的優點？';
    const questions = extractExamQuestions(text);
    expect(questions.length).toBe(2);
    expect(questions[0]).toContain('第一正規化');
    expect(questions[1]).toContain('B+ Tree');
  });

  test('POST /api/analytics/heatmap/analyze matches exam questions to lecture chunks and updates hit counts', async () => {
    const updateCalls = [];
    jest.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
      if (typeof sql === 'string' && sql.includes("doc_category = 'exam'") && sql.includes('FROM documents')) {
        return {
          rowCount: 1,
          rows: [{ id: 'exam-doc-1', original_filename: '112期末考.pdf', course_id: 'course-1' }],
        };
      }
      if (typeof sql === 'string' && sql.includes("COALESCE(doc_category, 'lecture') = 'lecture'") && sql.includes('FROM documents')) {
        return {
          rowCount: 1,
          rows: [{ id: 'lec-doc-1', original_filename: '正規化講義.pdf', course_id: 'course-1' }],
        };
      }
      if (typeof sql === 'string' && sql.includes('SET exam_hit_count = 0')) {
        return { rowCount: 2, rows: [] };
      }
      if (typeof sql === 'string' && sql.includes('FROM document_chunks c') && sql.includes('JOIN documents d')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: 'exam-chunk-1',
              document_id: 'exam-doc-1',
              content: '1. 請說明資料庫第一正規化 (1NF) 的定義。\n2. 請說明 B+ Tree 節點分裂過程。',
              original_filename: '112期末考.pdf',
            },
          ],
        };
      }
      if (typeof sql === 'string' && sql.includes('SET exam_hit_count = $1, matched_exam_titles = $2')) {
        updateCalls.push(params);
        return { rowCount: 1, rows: [] };
      }
      if (typeof sql === 'string' && sql.includes('SELECT id, document_id') && sql.includes('FROM document_chunks')) {
        return {
          rowCount: 2,
          rows: [
            { id: 'lec-chunk-1', document_id: 'lec-doc-1' },
            { id: 'lec-chunk-2', document_id: 'lec-doc-1' },
          ],
        };
      }
      return { rowCount: 0, rows: [] };
    });

    jest.spyOn(searchService, 'searchChunks').mockImplementation(async ({ queryStr }) => {
      if (queryStr.includes('正規化')) {
        return [
          {
            id: 'lec-chunk-1',
            document_id: 'lec-doc-1',
            chunk_index: 0,
            page_number: 3,
            original_filename: '正規化講義.pdf',
            content: '第一正規化 (1NF) 要求所有欄位具備原子性。',
          },
        ];
      }
      return [];
    });

    const res = await request(authApp)
      .post('/api/analytics/heatmap/analyze')
      .send({ courseId: 'course-1' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.totalExamDocs).toBe(1);
    expect(res.body.data.totalQuestions).toBe(2);
    expect(res.body.data.topHotChunks).toHaveLength(1);
    expect(res.body.data.topHotChunks[0].examHitCount).toBe(1);
    expect(res.body.data.topHotChunks[0].matchedExamTitles).toContain('112期末考.pdf');
    expect(res.body.data.documentCoverage[0].coverageRate).toBe(50);
    expect(updateCalls).toHaveLength(1);
  });

  test('analyzeHeatmap deduplicates multiple sub-questions from the same exam paper (1 per examDocumentId, 2 across two exams)', async () => {
    const updateCalls = [];
    jest.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
      if (typeof sql === 'string' && sql.includes("doc_category = 'exam'") && sql.includes('FROM documents')) {
        return {
          rowCount: 2,
          rows: [
            { id: 'exam-doc-a', original_filename: '111期末考.pdf', course_id: 'course-1' },
            { id: 'exam-doc-b', original_filename: '112期末考.pdf', course_id: 'course-1' },
          ],
        };
      }
      if (typeof sql === 'string' && sql.includes("COALESCE(doc_category, 'lecture') = 'lecture'") && sql.includes('FROM documents')) {
        return {
          rowCount: 1,
          rows: [{ id: 'lec-doc-1', original_filename: '機率統計.pdf', course_id: 'course-1' }],
        };
      }
      if (typeof sql === 'string' && sql.includes('SET exam_hit_count = 0')) {
        return { rowCount: 1, rows: [] };
      }
      if (typeof sql === 'string' && sql.includes('FROM document_chunks c') && sql.includes('JOIN documents d')) {
        return {
          rowCount: 2,
          rows: [
            {
              id: 'exam-chunk-a',
              document_id: 'exam-doc-a',
              content: '1. (a) 計算常態分配期望值。\n2. (b) 計算常態分配變異數。\n3. (c) 證明常態分配動差母函數。',
              original_filename: '111期末考.pdf',
            },
            {
              id: 'exam-chunk-b',
              document_id: 'exam-doc-b',
              content: '1. 請計算標準常態分配的期望值與變異數。',
              original_filename: '112期末考.pdf',
            },
          ],
        };
      }
      if (typeof sql === 'string' && sql.includes('SET exam_hit_count = $1, matched_exam_titles = $2')) {
        updateCalls.push(params);
        return { rowCount: 1, rows: [] };
      }
      if (typeof sql === 'string' && sql.includes('SELECT id, document_id') && sql.includes('FROM document_chunks')) {
        return {
          rowCount: 1,
          rows: [{ id: 'lec-chunk-normal', document_id: 'lec-doc-1' }],
        };
      }
      return { rowCount: 0, rows: [] };
    });

    jest.spyOn(searchService, 'searchChunks').mockResolvedValue([
      {
        id: 'lec-chunk-normal',
        document_id: 'lec-doc-1',
        chunk_index: 0,
        page_number: 5,
        original_filename: '機率統計.pdf',
        content: '常態分配期望值與變異數。',
      },
    ]);

    const res = await request(authApp)
      .post('/api/analytics/heatmap/analyze')
      .send({ courseId: 'course-1' });

    expect(res.status).toBe(200);
    expect(res.body.data.totalQuestions).toBe(4);
    expect(res.body.data.topHotChunks[0].examHitCount).toBe(2);
    expect(res.body.data.topHotChunks[0].matchedExamTitles).toEqual(['111期末考.pdf', '112期末考.pdf']);
    expect(res.body.data.hotspots[0]).toMatchObject({
      documentId: 'lec-doc-1',
      documentTitle: '機率統計.pdf',
      pageNumber: 5,
      hitCount: 2,
    });
  });

  test('GET /api/analytics/heatmap returns totalExamDocs and sorted hotspots', async () => {
    jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
      if (typeof sql === 'string' && sql.includes('COUNT(*)::int AS total')) {
        return { rowCount: 1, rows: [{ total: 3 }] };
      }
      if (typeof sql === 'string' && sql.includes('FROM document_chunks c')) {
        return {
          rowCount: 2,
          rows: [
            {
              document_id: 'lec-1',
              document_title: 'ch1.pdf',
              page_number: 2,
              hit_count: 3,
              matched_exam_titles: ['110.pdf', '111.pdf', '112.pdf'],
              content: '貝氏定理核心定義',
            },
            {
              document_id: 'lec-1',
              document_title: 'ch1.pdf',
              page_number: 7,
              hit_count: 1,
              matched_exam_titles: ['112.pdf'],
              content: '條件期望值性質',
            },
          ],
        };
      }
      return { rowCount: 0, rows: [] };
    });

    const res = await request(authApp).get('/api/analytics/heatmap?courseId=course-1');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.totalExamDocs).toBe(3);
    expect(res.body.data.hotspots).toHaveLength(2);
    expect(res.body.data.hotspots[0]).toMatchObject({
      documentId: 'lec-1',
      documentTitle: 'ch1.pdf',
      pageNumber: 2,
      hitCount: 3,
    });
  });

  test('1 exam with 8 sub-questions and 8 lecture chunks on page 2 yields strict examHitCount = 1 for page 2 and cheat sheet cards', async () => {
    const eightLectureChunks = Array.from({ length: 8 }, (_, idx) => ({
      id: `lec-p2-c${idx + 1}`,
      document_id: 'lec-doc-p2',
      chunk_index: idx,
      page_number: 2,
      original_filename: 'ch2-stats.pdf',
      content: `第 2 頁第 ${idx + 1} 段：型一錯誤與顯著水準定義`,
      exam_hit_count: 1,
    }));

    const examQuestionsText = Array.from({ length: 8 }, (_, idx) => `${idx + 1}. 顯著水準題目 ${idx + 1}`).join('\n');

    jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
      if (typeof sql === 'string' && sql.includes('COUNT(*)::int AS total_exams')) {
        return { rowCount: 1, rows: [{ total_exams: 1 }] };
      }
      if (typeof sql === 'string' && sql.includes("doc_category = 'exam'") && sql.includes('FROM documents')) {
        return {
          rowCount: 1,
          rows: [{ id: 'single-exam-1', original_filename: '112期中考.pdf', course_id: 'course-1' }],
        };
      }
      if (typeof sql === 'string' && sql.includes("COALESCE(doc_category, 'lecture') = 'lecture'") && sql.includes('FROM documents')) {
        return {
          rowCount: 1,
          rows: [{ id: 'lec-doc-p2', original_filename: 'ch2-stats.pdf', course_id: 'course-1' }],
        };
      }
      if (typeof sql === 'string' && sql.includes('SET exam_hit_count = 0')) {
        return { rowCount: 8, rows: [] };
      }
      if (typeof sql === 'string' && sql.includes('FROM document_chunks c') && sql.includes('JOIN documents d') && sql.includes('d.original_filename')) {
        return { rowCount: 8, rows: eightLectureChunks };
      }
      if (typeof sql === 'string' && sql.includes('FROM document_chunks c') && sql.includes('JOIN documents d')) {
        return {
          rowCount: 1,
          rows: [{ id: 'exam-c1', document_id: 'single-exam-1', content: examQuestionsText, original_filename: '112期中考.pdf' }],
        };
      }
      if (typeof sql === 'string' && sql.includes('SELECT id, document_id') && sql.includes('FROM document_chunks')) {
        return { rowCount: 8, rows: eightLectureChunks.map((c) => ({ id: c.id, document_id: c.document_id })) };
      }
      if (typeof sql === 'string' && sql.includes('SELECT id FROM cheat_sheets')) {
        return { rowCount: 0, rows: [] };
      }
      if (typeof sql === 'string' && sql.includes('INSERT INTO cheat_sheets')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: 'cs-cap-1',
              user_id: mockUserId,
              course_id: 'course-1',
              title: '單考卷去重大抄',
              subtitle: '測試',
              focus_mode: 'comprehensive',
              sections_json: [
                {
                  heading: '假設檢定',
                  type: 'cards',
                  items: [
                    {
                      concept: '顯著水準',
                      content: '$\\alpha$',
                      tip: '',
                      documentId: 'lec-doc-p2',
                      documentTitle: 'ch2-stats.pdf',
                      pageNumber: 2,
                      examHitCount: 1,
                    },
                  ],
                },
              ],
              updated_at: '2026-12-12T00:00:00Z',
            },
          ],
        };
      }
      return { rowCount: 0, rows: [] };
    });

    jest.spyOn(searchService, 'searchChunks').mockResolvedValue(eightLectureChunks);

    const heatmapRes = await request(authApp)
      .post('/api/analytics/heatmap')
      .send({ courseId: 'course-1' });

    expect(heatmapRes.status).toBe(200);
    expect(heatmapRes.body.data.totalExamDocs).toBe(1);
    expect(heatmapRes.body.data.hotspots).toHaveLength(1);
    expect(heatmapRes.body.data.hotspots[0].pageNumber).toBe(2);
    expect(heatmapRes.body.data.hotspots[0].hitCount).toBe(1);

    // 即使 LLM 試圖回傳灌水的 examHitCount: 8，系統也必須強制壓回真實考卷數 1
    jest.spyOn(AiProviderAdapter.prototype, 'generateChatCompletion').mockResolvedValueOnce({
      model: 'gemini-3.8-flash',
      content: JSON.stringify({
        title: '單考卷去重大抄',
        subtitle: '測試',
        sections: [
          {
            heading: '假設檢定',
            type: 'cards',
            items: [
              {
                concept: '顯著水準',
                content: '$\\alpha$',
                documentId: 'lec-doc-p2',
                documentTitle: 'ch2-stats.pdf',
                pageNumber: 2,
                examHitCount: 8,
              },
            ],
          },
        ],
      }),
    });

    const csRes = await request(authApp)
      .post('/api/analytics/cheatsheet/generate')
      .send({ courseId: 'course-1', apiKey: 'test-key' });

    expect(csRes.status).toBe(200);
    expect(csRes.body.data.sections[0].items[0].examHitCount).toBe(1);
  });

  test('GET /api/analytics/heatmap/document/:documentId returns chunk heatmap data and 404 when missing', async () => {
    jest.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
      if (typeof sql === 'string' && sql.includes('FROM documents') && params[0] === 'missing-doc') {
        return { rowCount: 0, rows: [] };
      }
      if (typeof sql === 'string' && sql.includes('FROM documents')) {
        return {
          rowCount: 1,
          rows: [{ id: 'lec-doc-1', original_filename: '演算法.pdf', doc_category: 'lecture', status: 'completed' }],
        };
      }
      if (typeof sql === 'string' && sql.includes('FROM document_chunks')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: 'c1',
              chunk_index: 0,
              page_number: 2,
              content: '動態規劃具備最佳子結構性質。',
              exam_hit_count: 3,
              matched_exam_titles: ['111期中考.pdf', '112期中考.pdf'],
            },
          ],
        };
      }
      return { rowCount: 0, rows: [] };
    });

    const missingRes = await request(authApp).get('/api/analytics/heatmap/document/missing-doc');
    expect(missingRes.status).toBe(404);

    const okRes = await request(authApp).get('/api/analytics/heatmap/document/lec-doc-1');
    expect(okRes.status).toBe(200);
    expect(okRes.body.data.chunks).toHaveLength(1);
    expect(okRes.body.data.chunks[0].exam_hit_count).toBe(3);
  });

  test('POST /api/analytics/heatmap/predict generates predicted exam questions from cold chunks', async () => {
    jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
      if (typeof sql === 'string' && sql.includes('COALESCE(c.exam_hit_count, 0) = 0')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: 'cold-1',
              document_id: 'lec-doc-1',
              chunk_index: 4,
              page_number: 12,
              original_filename: '作業系統.pdf',
              content: '定義：死結（Deadlock）的四個必要條件包含互斥、持有與等待、不可搶奪與循環等待。',
            },
          ],
        };
      }
      return { rowCount: 0, rows: [] };
    });

    jest.spyOn(AiProviderAdapter.prototype, 'generateChatCompletion').mockResolvedValue({
      model: 'gemini-3.8-flash',
      content: JSON.stringify({
        predictions: [
          {
            question: '請列出作業系統中死結發生的四個必要條件並簡述之。',
            answer: '互斥、持有與等待、不可搶奪、循環等待。',
            explanation: '四個條件同時成立時系統才可能進入死結狀態。',
            sourceDocTitle: '作業系統.pdf',
            pageNumber: 12,
            reason: '屬於核心定義且歷屆未考過',
          },
        ],
      }),
    });

    const res = await request(authApp)
      .post('/api/analytics/heatmap/predict')
      .send({ courseId: 'course-1', apiKey: 'test-key' });

    expect(res.status).toBe(200);
    expect(res.body.data.predictions).toHaveLength(1);
    expect(res.body.data.predictions[0].pageNumber).toBe(12);
    expect(res.body.data.coldChunkCount).toBe(1);
  });

  test('POST /api/analytics/graph/build and GET /api/analytics/graph persist and retrieve concept graph', async () => {
    const sampleNodes = [
      {
        id: 'n1',
        label: '二元搜尋樹',
        category: '資料結構',
        importance: 5,
        summary: '左子樹小於根節點、右子樹大於根節點的樹狀結構',
        sourceDocId: 'doc-1',
        sourceDocTitle: '樹狀結構.pdf',
        pageNumber: 4,
        examHitCount: 2,
      },
      {
        id: 'n2',
        label: 'AVL 樹',
        category: '資料結構',
        importance: 4,
        summary: '透過旋轉維持平衡的二元搜尋樹',
        sourceDocId: 'doc-1',
        sourceDocTitle: '樹狀結構.pdf',
        pageNumber: 9,
        examHitCount: 1,
      },
    ];
    const sampleEdges = [{ source: 'n1', target: 'n2', relation: '演進為' }];

    jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
      if (typeof sql === 'string' && sql.includes('FROM document_chunks c')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: 'c1',
              document_id: 'doc-1',
              chunk_index: 0,
              page_number: 4,
              exam_hit_count: 2,
              original_filename: '樹狀結構.pdf',
              course_name: '資料結構',
              content: '二元搜尋樹與 AVL 平衡樹的定義與旋轉操作。',
            },
          ],
        };
      }
      if (typeof sql === 'string' && sql.includes('SELECT id FROM concept_graphs')) {
        return { rowCount: 0, rows: [] };
      }
      if (typeof sql === 'string' && sql.includes('INSERT INTO concept_graphs')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: 'graph-1',
              user_id: mockUserId,
              course_id: 'course-1',
              nodes_json: sampleNodes,
              edges_json: sampleEdges,
              updated_at: '2026-12-09T00:00:00.000Z',
            },
          ],
        };
      }
      if (typeof sql === 'string' && sql.includes('FROM concept_graphs')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: 'graph-1',
              course_id: 'course-1',
              nodes_json: sampleNodes,
              edges_json: sampleEdges,
              updated_at: '2026-12-09T00:00:00.000Z',
            },
          ],
        };
      }
      return { rowCount: 0, rows: [] };
    });

    jest.spyOn(AiProviderAdapter.prototype, 'generateChatCompletion').mockResolvedValue({
      model: 'gemini-3.8-flash',
      content: JSON.stringify({ nodes: sampleNodes, edges: sampleEdges }),
    });

    const buildRes = await request(authApp)
      .post('/api/analytics/graph/build')
      .send({ courseId: 'course-1', apiKey: 'test-key' });

    expect(buildRes.status).toBe(200);
    expect(buildRes.body.data.graphId).toBe('graph-1');
    expect(buildRes.body.data.nodes).toHaveLength(2);
    expect(buildRes.body.data.edges).toHaveLength(1);

    const getRes = await request(authApp).get('/api/analytics/graph?courseId=course-1');
    expect(getRes.status).toBe(200);
    expect(getRes.body.data.graphId).toBe('graph-1');
    expect(getRes.body.data.nodes).toHaveLength(2);
  });

  test('safeParseLLMJson handles Markdown fences, trailing commas, LaTeX backslashes, and truncated JSON', () => {
    const dirty = '以下是結果：\n```json\n{"nodes":[{"id":"n1","label":"公式 \\frac{a}{b} \\neq 0","summary":"第一行\n第二行",},],"edges":[],}\n```\n希望有幫助！';
    const parsed = safeParseLLMJson(dirty);
    expect(parsed.nodes).toHaveLength(1);
    expect(parsed.nodes[0].label).toContain('\\frac{a}{b}');
    expect(parsed.nodes[0].summary).toBe('第一行\n第二行');

    const truncated = '{"nodes":[{"id":"n1","label":"節點1","summary":"完整"},{"id":"n2","label":"截斷';
    const repaired = safeParseLLMJson(truncated);
    expect(Array.isArray(repaired.nodes)).toBe(true);
    expect(repaired.nodes.length).toBeGreaterThanOrEqual(1);
    expect(repaired.nodes[0].id).toBe('n1');
  });

  test('POST /api/analytics/graph/build retries once with temperature=0.2 if first LLM JSON fails', async () => {
    const validNodes = [{ id: 'n1', label: '雜湊表', category: '資料結構', importance: 5, summary: 'O(1) 查詢結構' }];
    jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
      if (typeof sql === 'string' && sql.includes('FROM document_chunks c')) {
        return {
          rowCount: 1,
          rows: [{ id: 'c1', document_id: 'doc-1', chunk_index: 0, page_number: 1, exam_hit_count: 0, original_filename: 'hash.pdf', course_name: '資結', content: '雜湊表介紹' }],
        };
      }
      if (typeof sql === 'string' && sql.includes('SELECT id FROM concept_graphs')) {
        return { rowCount: 0, rows: [] };
      }
      if (typeof sql === 'string' && sql.includes('INSERT INTO concept_graphs')) {
        return {
          rowCount: 1,
          rows: [{ id: 'graph-retry-1', user_id: mockUserId, course_id: null, nodes_json: validNodes, edges_json: [], updated_at: '2026-12-11T00:00:00Z' }],
        };
      }
      return { rowCount: 0, rows: [] };
    });

    const spy = jest.spyOn(AiProviderAdapter.prototype, 'generateChatCompletion')
      .mockResolvedValueOnce({ model: 'gemini-3.8-flash', content: '無法解析的純文字回覆' })
      .mockResolvedValueOnce({ model: 'gemini-3.8-flash', content: JSON.stringify({ nodes: validNodes, edges: [] }) });

    const res = await request(authApp)
      .post('/api/analytics/graph/build')
      .send({ apiKey: 'test-key' });

    expect(res.status).toBe(200);
    expect(res.body.data.graphId).toBe('graph-retry-1');
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy.mock.calls[1][0].temperature).toBe(0.2);
  });

  test('POST /api/analytics/cheatsheet/generate generates and saves structured cheat sheet', async () => {
    const mockCheatSheet = {
      title: '機率與統計考前大抄',
      subtitle: '核心公式與高頻考點總整理',
      sections: [
        {
          heading: '假設檢定',
          type: 'cards',
          items: [
            {
              concept: '型一錯誤與顯著水準',
              content: '拒絕真實的 $H_0$ 之機率，記為 $\\alpha \\neq 0$。',
              tip: '口訣：棄真為型一',
              documentId: 'doc-lec-1',
              documentTitle: 'ch1-probStat.pdf',
              pageNumber: 3,
              examHitCount: 2,
            },
          ],
        },
      ],
    };

    jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
      if (typeof sql === 'string' && sql.includes('FROM document_chunks c')) {
        return {
          rowCount: 1,
          rows: [
            {
              chunk_id: 'chunk-cs-1',
              document_id: 'doc-lec-1',
              document_title: 'ch1-probStat.pdf',
              page_number: 3,
              content: 'Type I error alpha',
              exam_hit_count: 2,
            },
          ],
        };
      }
      if (typeof sql === 'string' && sql.includes('SELECT id FROM cheat_sheets')) {
        return { rowCount: 0, rows: [] };
      }
      if (typeof sql === 'string' && sql.includes('INSERT INTO cheat_sheets')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: 'cs-1',
              user_id: mockUserId,
              course_id: 'course-1',
              title: mockCheatSheet.title,
              subtitle: mockCheatSheet.subtitle,
              focus_mode: 'comprehensive',
              sections_json: mockCheatSheet.sections,
              updated_at: '2026-12-12T00:00:00Z',
            },
          ],
        };
      }
      return { rowCount: 0, rows: [] };
    });

    jest.spyOn(AiProviderAdapter.prototype, 'generateChatCompletion').mockResolvedValueOnce({
      model: 'gemini-3.8-flash',
      content: JSON.stringify(mockCheatSheet),
    });

    const res = await request(authApp)
      .post('/api/analytics/cheatsheet/generate')
      .send({
        courseId: 'course-1',
        focusMode: 'comprehensive',
        prioritizeExamHits: true,
        condenseToOnePage: false,
        apiKey: 'test-key',
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.id).toBe('cs-1');
    expect(res.body.data.title).toBe('機率與統計考前大抄');
    expect(res.body.data.sections[0].items[0].pageNumber).toBe(3);
  });

  test('GET /api/analytics/cheatsheet & POST /api/analytics/cheatsheet/save', async () => {
    const savedSections = [
      {
        heading: '常態分配',
        type: 'cards',
        items: [
          {
            concept: 'Z 分數',
            content: '$Z = \\frac{X - \\mu}{\\sigma}$',
            tip: '標準化公式',
            documentId: 'doc-1',
            documentTitle: 'ch2.pdf',
            pageNumber: 5,
            examHitCount: 1,
          },
        ],
      },
    ];

    jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
      if (typeof sql === 'string' && sql.includes('SELECT id FROM cheat_sheets')) {
        return { rowCount: 1, rows: [{ id: 'cs-existing' }] };
      }
      if (typeof sql === 'string' && sql.includes('UPDATE cheat_sheets')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: 'cs-existing',
              user_id: mockUserId,
              course_id: null,
              title: '自訂大抄',
              subtitle: '考前精簡版',
              focus_mode: 'formulas',
              sections_json: savedSections,
              updated_at: '2026-12-12T01:00:00Z',
            },
          ],
        };
      }
      if (typeof sql === 'string' && sql.includes('FROM cheat_sheets')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: 'cs-existing',
              user_id: mockUserId,
              course_id: null,
              title: '自訂大抄',
              subtitle: '考前精簡版',
              focus_mode: 'formulas',
              sections_json: savedSections,
              updated_at: '2026-12-12T01:00:00Z',
            },
          ],
        };
      }
      return { rowCount: 0, rows: [] };
    });

    const saveRes = await request(authApp)
      .post('/api/analytics/cheatsheet/save')
      .send({
        title: '自訂大抄',
        subtitle: '考前精簡版',
        focusMode: 'formulas',
        sections: savedSections,
      });

    expect(saveRes.status).toBe(200);
    expect(saveRes.body.data.id).toBe('cs-existing');

    const getRes = await request(authApp).get('/api/analytics/cheatsheet');
    expect(getRes.status).toBe(200);
    expect(getRes.body.data.title).toBe('自訂大抄');
    expect(getRes.body.data.sections).toHaveLength(1);
  });
});
