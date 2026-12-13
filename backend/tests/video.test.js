import { jest } from '@jest/globals';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db/index.js';
import { storageAdapter } from '../src/storage/index.js';
import { MAX_MEDIA_FILE_SIZE_BYTES, MEDIA_EXTENSIONS } from '../src/services/documentService.js';
import { formatTimestampLabel, WHISPER_SEGMENT_MAX_BYTES, SEGMENT_DURATION_SECONDS } from '../src/services/mediaParser.js';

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

  test('Media upload limits and timestamp offset formatting support up to 500MB and segmented Whisper transcription', () => {
    expect(MAX_MEDIA_FILE_SIZE_BYTES).toBe(500 * 1024 * 1024);
    expect(Object.keys(MEDIA_EXTENSIONS)).toEqual(['.mp4', '.webm', '.mp3', '.m4a']);
    expect(WHISPER_SEGMENT_MAX_BYTES).toBe(20 * 1024 * 1024);
    expect(SEGMENT_DURATION_SECONDS).toBe(900);
    expect(formatTimestampLabel(12)).toBe('00:12');
    expect(formatTimestampLabel(900)).toBe('15:00');
    expect(formatTimestampLabel(3665)).toBe('01:01:05');
  });

  test('POST /api/documents/:id/reparse returns 404 when original file is missing and 200 when binary exists', async () => {
    jest.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
      if (typeof sql === 'string' && sql.includes('FROM documents') && params?.[0] === 'doc-missing-file') {
        return {
          rowCount: 1,
          rows: [{
            id: 'doc-missing-file',
            user_id: mockUserId,
            storage_path: 'users/missing/file.mp4',
            has_binary: false,
          }],
        };
      }
      if (typeof sql === 'string' && sql.includes('FROM documents') && params?.[0] === 'doc-has-bin') {
        return {
          rowCount: 1,
          rows: [{
            id: 'doc-has-bin',
            user_id: mockUserId,
            storage_path: 'users/ok/file.pdf',
            has_binary: true,
          }],
        };
      }
      return { rowCount: 1, rows: [] };
    });

    const missingRes = await request(authApp).post('/api/documents/doc-missing-file/reparse');
    expect(missingRes.status).toBe(404);
    expect(missingRes.body.error.message).toContain('重新上傳');

    const okRes = await request(authApp)
      .post('/api/documents/doc-has-bin/reparse')
      .set('x-groq-api-key', 'gsk_test_key');
    expect(okRes.status).toBe(200);
    expect(okRes.body.success).toBe(true);
    expect(okRes.body.data.status).toBe('processing');
  });

  test('GET /api/documents/:id/stream supports HTTP 206 Partial Content from disk and returns 404 when missing without querying BYTEA', async () => {
    const mockMp4 = Buffer.from('0123456789ABCDEF');
    const relPath = 'test-stream/range-test.mp4';
    await storageAdapter.saveFile(relPath, mockMp4);

    try {
      jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
        if (typeof sql === 'string' && sql.includes('FROM documents')) {
          return {
            rowCount: 1,
            rows: [{
              id: 'doc-stream-1',
              user_id: mockUserId,
              original_filename: 'lecture.mp4',
              storage_path: relPath,
              file_size: mockMp4.length,
              mime_type: 'video/mp4',
              file_extension: '.mp4',
              media_type: 'video',
              checksum_sha256: 'abc123',
            }],
          };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(authApp)
        .get('/api/documents/doc-stream-1/stream')
        .set('Range', 'bytes=4-9');

      expect(res.status).toBe(206);
      expect(res.headers['accept-ranges']).toBe('bytes');
      expect(res.headers['content-range']).toBe('bytes 4-9/16');
      expect(res.headers['content-length']).toBe('6');
    } finally {
      await storageAdapter.deleteFile(relPath);
    }

    const missingRes = await request(authApp).get('/api/documents/doc-stream-1/stream');
    expect(missingRes.status).toBe(404);
    expect(missingRes.body.error.message).toContain('原檔已於伺服器部署時釋放');
  });
});
