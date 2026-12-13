import { jest } from '@jest/globals';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { Readable } from 'stream';
import { createApp } from '../src/app.js';
import { LocalStorageAdapter, storageAdapter } from '../src/storage/index.js';
import { ALLOWED_EXTENSIONS, MAX_FILE_SIZE_BYTES, fixFilenameEncoding, sanitizeFilename } from '../src/services/documentService.js';
import { pool } from '../src/db/index.js';

describe('Step 3: Document Management System Tests', () => {
  let app;
  const testStorageDir = path.join(process.cwd(), 'tmp_test_storage');
  let testAdapter;

  beforeAll(() => {
    testAdapter = new LocalStorageAdapter(testStorageDir);
    app = createApp();
  });

  afterAll(async () => {
    if (fs.existsSync(testStorageDir)) {
      await fs.promises.rm(testStorageDir, { recursive: true, force: true });
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('1. StorageAdapter & Security Tests', () => {
    test('resolveSafePath should prevent Path Traversal attacks', () => {
      expect(() => {
        testAdapter.resolveSafePath('../../etc/passwd');
      }).toThrow('SECURITY_ERROR: Path traversal detected');
    });

    test('fixFilenameEncoding should recover UTF-8 Chinese filenames garbled by Latin1', () => {
      const original = '3.2 講義.pdf';
      const garbled = Buffer.from(original, 'utf8').toString('latin1');
      expect(fixFilenameEncoding(garbled)).toBe(original);

      const mathOriginal = '3.2 數列與級數.pdf';
      const mathGarbled = Buffer.from(mathOriginal, 'utf8').toString('latin1');
      expect(fixFilenameEncoding(mathGarbled)).toBe(mathOriginal);

      expect(fixFilenameEncoding('3.2 數列與級數.pdf')).toBe('3.2 數列與級數.pdf');
      expect(fixFilenameEncoding('regular_document.docx')).toBe('regular_document.docx');
    });

    test('sanitizeFilename should completely preserve Chinese characters and not replace with x', () => {
      expect(sanitizeFilename('3.2 講義.pdf')).toBe('3.2 講義.pdf');
      expect(sanitizeFilename('3.2 數列與級數.pdf')).toBe('3.2 數列與級數.pdf');
      expect(sanitizeFilename('高等微積分與線性代數整理.pdf')).toBe('高等微積分與線性代數整理.pdf');
      expect(sanitizeFilename('作業系統概論 (OS) - 期中整理 2024.docx')).toBe('作業系統概論 (OS) - 期中整理 2024.docx');
      expect(sanitizeFilename('../../危險路徑_講義.pdf')).toBe('_.._危險路徑_講義.pdf');
    });

    test('saveFile should save buffer and compute valid SHA-256', async () => {
      const content = Buffer.from('Hello Lecture Cloud Platform!');
      const expectedChecksum = crypto.createHash('sha256').update(content).digest('hex');
      const res = await testAdapter.saveFile('test/file1.txt', content);
      expect(res.storagePath).toBe('test/file1.txt');
      expect(res.checksum).toBe(expectedChecksum);
      expect(res.size).toBe(content.length);
      expect(testAdapter.fileExists('test/file1.txt')).toBe(true);
    });

    test('deleteFile should safely remove existing file', async () => {
      const deleted = await testAdapter.deleteFile('test/file1.txt');
      expect(deleted).toBe(true);
      expect(testAdapter.fileExists('test/file1.txt')).toBe(false);
    });
  });

  describe('2. Document Format Validation', () => {
    test('Allowed extensions should contain all 8 major formats', () => {
      expect(ALLOWED_EXTENSIONS['.pdf']).toBe('application/pdf');
      expect(ALLOWED_EXTENSIONS['.docx']).toBeDefined();
      expect(ALLOWED_EXTENSIONS['.xlsx']).toBeDefined();
      expect(ALLOWED_EXTENSIONS['.pptx']).toBeDefined();
      expect(ALLOWED_EXTENSIONS['.txt']).toBe('text/plain');
      expect(ALLOWED_EXTENSIONS['.md']).toBe('text/markdown');
      expect(ALLOWED_EXTENSIONS['.csv']).toBe('text/csv');
      expect(ALLOWED_EXTENSIONS['.png']).toBe('image/png');
    });
  });

  describe('3. Document API Authorization & Isolation (requireAuth)', () => {
    test('POST /api/documents/upload without session should return 401', async () => {
      const res = await request(app).post('/api/documents/upload');
      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    test('GET /api/documents without session should return 401', async () => {
      const res = await request(app).get('/api/documents');
      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });
  });

  describe('4. Document API with Authenticated Session (Mocked DB)', () => {
    const mockUserId = 'mock-user-uuid-111';
    let authApp;

    beforeAll(() => {
      authApp = createApp({
        testUser: {
          id: mockUserId,
          email: 'user1@test.com',
          displayName: 'User One',
        }
      });
    });

    test('POST /api/documents/upload should reject unsupported extension', async () => {
      const res = await request(authApp)
        .post('/api/documents/upload')
        .attach('file', Buffer.from('malicious content'), 'exploit.exe');

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('UNSUPPORTED_FILE_TYPE');
    });

    test('POST /api/documents/upload should succeed for PDF lecture file', async () => {
      const fakeDoc = {
        id: 'doc-uuid-999',
        user_id: mockUserId,
        course_id: null,
        original_filename: 'Lecture01_Intro.pdf',
        storage_path: `users/${mockUserId}/doc-uuid-999/fake.pdf`,
        file_size: 1024,
        mime_type: 'application/pdf',
        file_extension: '.pdf',
        checksum_sha256: 'fakehash123456789',
        status: 'pending',
        processing_version: 1,
        created_at: new Date().toISOString(),
      };

      jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
        if (typeof sql === 'string' && sql.includes('INSERT INTO documents')) {
          return { rowCount: 1, rows: [fakeDoc] };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(authApp)
        .post('/api/documents/upload')
        .attach('file', Buffer.from('%PDF-1.4 Mock PDF Content'), 'Lecture01_Intro.pdf');

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.id).toBe(fakeDoc.id);
      expect(res.body.data.status).toBe('pending');
      expect(res.body.data.original_filename).toBe('Lecture01_Intro.pdf');
    });

    test('GET /api/documents should query documents for current user', async () => {
      const mockItems = [
        {
          id: 'doc-1',
          user_id: mockUserId,
          original_filename: 'Math.pdf',
          file_size: 2048,
          status: 'completed',
        }
      ];

      jest.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
        if (typeof sql === 'string' && sql.includes('SELECT COUNT(*)')) {
          return { rowCount: 1, rows: [{ total: '1' }] };
        }
        if (typeof sql === 'string' && sql.includes('SELECT id, user_id')) {
          return { rowCount: 1, rows: mockItems };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(authApp).get('/api/documents?page=1&limit=10');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.items.length).toBe(1);
      expect(res.body.data.total).toBe(1);
    });

    test('GET /api/documents/:id should reject IDOR access when file belongs to another user', async () => {
      jest.spyOn(pool, 'query').mockImplementation(async () => {
        return { rowCount: 0, rows: [] };
      });

      const res = await request(authApp).get('/api/documents/other-user-doc-id');
      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('DOCUMENT_NOT_FOUND');
    });

    test('DELETE /api/documents/:id should succeed and delete record', async () => {
      jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
        if (typeof sql === 'string' && sql.includes('DELETE FROM documents')) {
          return { rowCount: 1, rows: [{ storage_path: 'users/mock/doc/fake.pdf' }] };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(authApp).delete('/api/documents/doc-to-delete');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    test('GET /api/documents/:id/preview should return inline Content-Disposition and nosniff header', async () => {
      const mockDoc = {
        id: 'doc-preview-1',
        user_id: mockUserId,
        original_filename: 'Lecture_Preview.pdf',
        storage_path: 'test/preview.pdf',
        file_size: 15,
        mime_type: 'application/pdf',
        checksum_sha256: 'mock-sha-256',
      };

      jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
        if (typeof sql === 'string' && sql.includes('SELECT id, user_id')) {
          return { rowCount: 1, rows: [mockDoc] };
        }
        return { rowCount: 0, rows: [] };
      });

      const mockStream = new Readable();
      mockStream.push('Mock PDF Stream');
      mockStream.push(null);
      jest.spyOn(storageAdapter, 'openStream').mockResolvedValue({ stream: mockStream, size: 15 });

      const res = await request(authApp).get('/api/documents/doc-preview-1/preview');
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('application/pdf');
      expect(res.headers['content-disposition']).toContain('inline');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.body.toString()).toBe('Mock PDF Stream');
    });

    test('POST /api/documents/upload should enforce 10MB limit and return friendly error', async () => {
      expect(MAX_FILE_SIZE_BYTES).toBe(10 * 1024 * 1024);
      const over10Mb = Buffer.alloc(10 * 1024 * 1024 + 1024, 'a');

      const res = await request(authApp)
        .post('/api/documents/upload')
        .attach('file', over10Mb, 'too_large.pdf');

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('FILE_TOO_LARGE');
      expect(res.body.error.message).toBe('檔案大小不可超過 10MB');
    });

    test('GET /api/documents should never select file_data or SELECT *', async () => {
      let capturedSql = '';
      jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
        if (typeof sql === 'string' && sql.includes('SELECT COUNT(*)')) {
          return { rowCount: 1, rows: [{ total: '0' }] };
        }
        if (typeof sql === 'string' && sql.includes('FROM documents')) {
          capturedSql = sql;
          return { rowCount: 0, rows: [] };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(authApp).get('/api/documents');
      expect(res.status).toBe(200);
      expect(capturedSql).not.toContain('SELECT *');
      expect(capturedSql).not.toContain('file_data');
    });

    test('GET /api/documents/:id/preview and /download should fallback to PostgreSQL BYTEA when disk file is missing', async () => {
      const pdfBuffer = Buffer.from('%PDF-1.4 DB Fallback Content');
      const mockDoc = {
        id: 'doc-db-fallback-1',
        user_id: mockUserId,
        original_filename: '雲端備份講義.pdf',
        storage_path: 'missing/on/ephemeral/disk.pdf',
        file_size: pdfBuffer.length,
        mime_type: 'application/pdf',
        file_extension: '.pdf',
        checksum_sha256: 'mock-sha-256',
      };

      jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
        if (typeof sql === 'string' && sql.includes('SELECT file_data, mime_type, file_size')) {
          return {
            rowCount: 1,
            rows: [{ file_data: pdfBuffer, mime_type: 'application/pdf', file_size: pdfBuffer.length }],
          };
        }
        if (typeof sql === 'string' && sql.includes('SELECT id, user_id')) {
          return { rowCount: 1, rows: [mockDoc] };
        }
        return { rowCount: 0, rows: [] };
      });

      const previewRes = await request(authApp).get('/api/documents/doc-db-fallback-1/preview');
      expect(previewRes.status).toBe(200);
      expect(previewRes.headers['content-type']).toContain('application/pdf');
      expect(previewRes.headers['content-disposition']).toContain('inline');
      expect(previewRes.headers['content-disposition']).toContain(encodeURIComponent('雲端備份講義.pdf'));
      expect(previewRes.body.toString()).toBe('%PDF-1.4 DB Fallback Content');

      const downloadRes = await request(authApp).get('/api/documents/doc-db-fallback-1/download');
      expect(downloadRes.status).toBe(200);
      expect(downloadRes.headers['content-disposition']).toContain('attachment');
      expect(downloadRes.body.toString()).toBe('%PDF-1.4 DB Fallback Content');
    });

    test('GET /api/documents/:id/preview should return 404 expired message when both disk and BYTEA are missing', async () => {
      const mockDoc = {
        id: 'doc-expired-1',
        user_id: mockUserId,
        original_filename: '已失效講義.pdf',
        storage_path: 'missing/on/disk.pdf',
        file_size: 100,
        mime_type: 'application/pdf',
        file_extension: '.pdf',
        checksum_sha256: 'mock-sha-256',
      };

      jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
        if (typeof sql === 'string' && sql.includes('SELECT file_data, mime_type, file_size')) {
          return { rowCount: 1, rows: [{ file_data: null, mime_type: 'application/pdf', file_size: 100 }] };
        }
        if (typeof sql === 'string' && sql.includes('SELECT id, user_id')) {
          return { rowCount: 1, rows: [mockDoc] };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(authApp).get('/api/documents/doc-expired-1/preview');
      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.error.message).toBe('此舊檔案已失效，請重新上傳');
    });

    test('GET /api/documents/storage/usage should return 1GB DB usage and user binary bytes', async () => {
      jest.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
        if (typeof sql === 'string' && sql.includes('pg_database_size')) {
          return { rowCount: 1, rows: [{ db_bytes: '52428800' }] };
        }
        if (typeof sql === 'string' && sql.includes('OCTET_LENGTH(file_data)')) {
          expect(params).toEqual([mockUserId]);
          return {
            rowCount: 1,
            rows: [{ document_count: 4, total_file_bytes: '10485760', user_binary_bytes: '8388608' }],
          };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(authApp).get('/api/documents/storage/usage');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toMatchObject({
        dbUsedBytes: 52428800,
        dbLimitBytes: 1073741824,
        userBinaryBytes: 8388608,
        documentCount: 4,
      });
    });

    test('POST /api/documents/:id/release-binary should clear file_data and keep chunks intact', async () => {
      const deleteSpy = jest.spyOn(storageAdapter, 'deleteFile').mockResolvedValue(true);
      jest.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
        if (typeof sql === 'string' && sql.includes('SET file_data = NULL')) {
          expect(params).toEqual(['doc-slim-1', mockUserId]);
          return { rowCount: 1, rows: [{ id: 'doc-slim-1', storage_path: 'users/mock/doc-slim-1/file.pdf' }] };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(authApp).post('/api/documents/doc-slim-1/release-binary');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toMatchObject({ id: 'doc-slim-1', hasBinary: false, released: true });
      expect(deleteSpy).toHaveBeenCalledWith('users/mock/doc-slim-1/file.pdf');
    });
  });
});
