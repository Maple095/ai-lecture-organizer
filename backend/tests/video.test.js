import { jest } from '@jest/globals';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db/index.js';

describe('Video & Transcript Chunks Tests', () => {
  const mockUserId = 'video-user-uuid-1';
  let authApp;

  beforeAll(() => {
    authApp = createApp({
      testUser: {
        id: mockUserId,
        email: 'video@test.com',
        displayName: 'Video Student',
      },
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('GET /api/documents/:id/chunks returns ordered chunks for authenticated owner', async () => {
    jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
      if (typeof sql === 'string' && sql.includes('FROM documents')) {
        return { rowCount: 1, rows: [{ id: 'doc-v1', user_id: mockUserId }] };
      }
      if (typeof sql === 'string' && sql.includes('FROM document_chunks')) {
        return {
          rowCount: 1,
          rows: [{ id: 'c1', chunk_index: 0, content: '[00:12] 測試逐字稿', timestamp_seconds: 12 }],
        };
      }
      return { rowCount: 0, rows: [] };
    });

    const res = await request(authApp).get('/api/documents/doc-v1/chunks');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.items).toHaveLength(1);
    expect(res.body.data.items[0].timestamp_seconds).toBe(12);
  });
});
