import { jest } from '@jest/globals';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db/index.js';

describe('GoodNotes Notebooks & Pages API Tests', () => {
  const mockUserId = 'nb-user-uuid-1';
  let authApp;
  let guestApp;

  beforeAll(() => {
    authApp = createApp({
      testUser: {
        id: mockUserId,
        email: 'notebook@test.com',
        displayName: 'Notebook Student',
      },
    });
    guestApp = createApp();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('Unauthenticated requests to /api/notebooks are rejected with 401', async () => {
    const res = await request(guestApp).get('/api/notebooks');
    expect(res.status).toBe(401);
  });

  test('GET /api/notebooks and POST /api/notebooks create notebook with initial page', async () => {
    jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
      if (typeof sql === 'string' && sql.includes('FROM notebooks n')) {
        return {
          rowCount: 1,
          rows: [{ id: 'nb-1', title: '演算法筆記', cover_color: '#2563eb', paper_template: 'cornell', page_count: 1 }],
        };
      }
      if (typeof sql === 'string' && sql.includes('INSERT INTO notebooks')) {
        return {
          rowCount: 1,
          rows: [{ id: 'nb-1', user_id: mockUserId, title: '演算法筆記', cover_color: '#2563eb', paper_template: 'cornell' }],
        };
      }
      if (typeof sql === 'string' && sql.includes('INSERT INTO notebook_pages')) {
        return {
          rowCount: 1,
          rows: [{ id: 'page-1', notebook_id: 'nb-1', page_order: 1, paper_template: 'cornell', strokes_json: [], text_blocks_json: [] }],
        };
      }
      return { rowCount: 0, rows: [] };
    });

    const listRes = await request(authApp).get('/api/notebooks');
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.items).toHaveLength(1);

    const createRes = await request(authApp)
      .post('/api/notebooks')
      .send({ title: '演算法筆記', paperTemplate: 'cornell' });
    expect(createRes.status).toBe(201);
    expect(createRes.body.data.initialPage.page_order).toBe(1);
    expect(createRes.body.data.paper_template).toBe('cornell');
  });

  test('PUT /api/notebooks/pages/:pageId saves strokes_json and text_blocks_json', async () => {
    const strokes = [{ tool: 'pen', color: '#1e293b', width: 2, points: [{ x: 10, y: 10 }, { x: 40, y: 40 }] }];
    const blocks = [{ id: 'tb-1', x: 50, y: 60, width: 300, content: '$$E = mc^2$$' }];

    jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
      if (typeof sql === 'string' && sql.includes('FROM notebook_pages p')) {
        return {
          rowCount: 1,
          rows: [{ id: 'page-1', notebook_id: 'nb-1', paper_template: 'lined', strokes_json: [], text_blocks_json: [] }],
        };
      }
      if (typeof sql === 'string' && sql.includes('UPDATE notebook_pages')) {
        return {
          rowCount: 1,
          rows: [{ id: 'page-1', notebook_id: 'nb-1', page_order: 1, paper_template: 'grid', strokes_json: strokes, text_blocks_json: blocks }],
        };
      }
      return { rowCount: 1, rows: [] };
    });

    const res = await request(authApp)
      .put('/api/notebooks/pages/page-1')
      .send({ paperTemplate: 'grid', strokesJson: strokes, textBlocksJson: blocks });

    expect(res.status).toBe(200);
    expect(res.body.data.paper_template).toBe('grid');
    expect(res.body.data.strokes_json).toHaveLength(1);
    expect(res.body.data.text_blocks_json).toHaveLength(1);
  });

  test('DELETE /api/notebooks/pages/:pageId prevents deleting the last remaining page', async () => {
    jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
      if (typeof sql === 'string' && sql.includes('FROM notebook_pages p')) {
        return { rowCount: 1, rows: [{ id: 'page-1', notebook_id: 'nb-1' }] };
      }
      if (typeof sql === 'string' && sql.includes('COUNT(*)::int AS cnt')) {
        return { rowCount: 1, rows: [{ cnt: 1 }] };
      }
      return { rowCount: 0, rows: [] };
    });

    const res = await request(authApp).delete('/api/notebooks/pages/page-1');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('CANNOT_DELETE_LAST_PAGE');
  });

  test('POST /api/notebooks/:id/import-document creates background pages and canvas cards', async () => {
    jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
      if (typeof sql === 'string' && sql.includes('FROM notebooks WHERE id = $1')) {
        return { rowCount: 1, rows: [{ id: 'nb-1', paper_template: 'lined' }] };
      }
      if (typeof sql === 'string' && sql.includes('FROM documents')) {
        return {
          rowCount: 1,
          rows: [{ id: 'doc-1', original_filename: '作業系統.pdf', file_extension: '.pdf', mime_type: 'application/pdf', page_count: 3 }],
        };
      }
      if (typeof sql === 'string' && sql.includes('COALESCE(MAX(page_order), 0)')) {
        return { rowCount: 1, rows: [{ max_order: 1 }] };
      }
      if (typeof sql === 'string' && sql.includes('INSERT INTO notebook_pages')) {
        return {
          rowCount: 1,
          rows: [{ id: 'new-p-1', notebook_id: 'nb-1', page_order: 2, background_doc_id: 'doc-1', background_page_number: 1 }],
        };
      }
      if (typeof sql === 'string' && sql.includes('FROM notebook_pages') && sql.includes('ORDER BY page_order DESC')) {
        return {
          rowCount: 1,
          rows: [{ id: 'page-1', notebook_id: 'nb-1', page_order: 1, paper_template: 'lined', strokes_json: [], text_blocks_json: [] }],
        };
      }
      if (typeof sql === 'string' && sql.includes('FROM document_chunks')) {
        return { rowCount: 1, rows: [{ content: '行程排班演算法重點' }] };
      }
      if (typeof sql === 'string' && sql.includes('FROM notebook_pages p')) {
        return {
          rowCount: 1,
          rows: [{ id: 'page-1', notebook_id: 'nb-1', paper_template: 'lined', strokes_json: [], text_blocks_json: [] }],
        };
      }
      if (typeof sql === 'string' && sql.includes('UPDATE notebook_pages')) {
        return {
          rowCount: 1,
          rows: [{ id: 'page-1', notebook_id: 'nb-1', text_blocks_json: [{ id: 'doc_card_1', type: 'doc_card', documentId: 'doc-1', pageNumber: 2 }] }],
        };
      }
      return { rowCount: 1, rows: [] };
    });

    const pagesRes = await request(authApp)
      .post('/api/notebooks/nb-1/import-document')
      .send({ documentId: 'doc-1', pageNumbers: [1, 2], insertMode: 'pages' });
    expect(pagesRes.status).toBe(201);
    expect(pagesRes.body.data.insertMode).toBe('pages');
    expect(pagesRes.body.data.createdPages).toHaveLength(2);

    const cardRes = await request(authApp)
      .post('/api/notebooks/nb-1/import-document')
      .send({ documentId: 'doc-1', pageNumbers: [2], insertMode: 'canvas_card' });
    expect(cardRes.status).toBe(201);
    expect(cardRes.body.data.insertMode).toBe('canvas_card');
    expect(cardRes.body.data.page.text_blocks_json).toHaveLength(1);
  });
});
