import { jest } from '@jest/globals';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { normalizeCourseColor } from '../src/services/courseService.js';
import { normalizeTags } from '../src/services/documentService.js';
import { pool } from '../src/db/index.js';

describe('Module 2: Courses, Tags & Document Filtering/Sorting Tests', () => {
  const mockUserId = 'course-user-uuid-1';
  let app;
  let authApp;

  beforeAll(() => {
    app = createApp();
    authApp = createApp({
      testUser: {
        id: mockUserId,
        email: 'student@example.com',
        displayName: 'Student',
      },
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('1. Utility Functions', () => {
    test('normalizeCourseColor should accept valid 6-digit hex colors and fallback otherwise', () => {
      expect(normalizeCourseColor('#10B981')).toBe('#10b981');
      expect(normalizeCourseColor('invalid')).toBe('#2563eb');
      expect(normalizeCourseColor(null)).toBe('#2563eb');
    });

    test('normalizeTags should split, trim, and deduplicate Chinese and English tags', () => {
      expect(normalizeTags('期中考, 第3章， 微積分 , 期中考')).toEqual(['期中考', '第3章', '微積分']);
      expect(normalizeTags(['AI', ' AI ', '', 'RAG'])).toEqual(['AI', 'RAG']);
      expect(normalizeTags('["重點", "考題"]')).toEqual(['重點', '考題']);
      expect(normalizeTags('')).toEqual([]);
    });
  });

  describe('2. Courses API Authorization & CRUD', () => {
    test('GET /api/courses should return 401 when unauthenticated', async () => {
      const res = await request(app).get('/api/courses');
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    test('GET /api/courses should list user courses with document_count', async () => {
      jest.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
        if (typeof sql === 'string' && sql.includes('FROM courses c')) {
          expect(params[0]).toBe(mockUserId);
          expect(sql).toContain('d.is_notebook_asset IS FALSE OR d.is_notebook_asset IS NULL');
          return {
            rowCount: 1,
            rows: [{
              id: 'course-1',
              user_id: mockUserId,
              name: '資料結構',
              code: 'CS201',
              color: '#10b981',
              document_count: 3,
            }],
          };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(authApp).get('/api/courses');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.items).toHaveLength(1);
      expect(res.body.data.items[0].name).toBe('資料結構');
      expect(res.body.data.items[0].document_count).toBe(3);
    });

    test('POST /api/courses should reject empty course name', async () => {
      const res = await request(authApp)
        .post('/api/courses')
        .send({ name: '   ' });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_COURSE_NAME');
    });

    test('POST /api/courses should create a course folder', async () => {
      jest.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
        if (typeof sql === 'string' && sql.includes('INSERT INTO courses')) {
          expect(params[0]).toBe(mockUserId);
          expect(params[1]).toBe('線性代數');
          expect(params[4]).toBe('#7c3aed');
          return {
            rowCount: 1,
            rows: [{
              id: 'course-new-1',
              user_id: mockUserId,
              name: '線性代數',
              code: 'MATH102',
              description: null,
              color: '#7c3aed',
            }],
          };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(authApp)
        .post('/api/courses')
        .send({ name: '線性代數', code: 'MATH102', color: '#7c3aed' });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.name).toBe('線性代數');
      expect(res.body.data.document_count).toBe(0);
    });

    test('DELETE /api/courses/:id should move documents to uncategorized and delete course', async () => {
      let movedToUncategorized = false;
      let deletedCourse = false;
      jest.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
        if (typeof sql === 'string' && sql.includes('SELECT id FROM courses WHERE id = $1 AND user_id = $2')) {
          return { rowCount: 1, rows: [{ id: 'course-1' }] };
        }
        if (typeof sql === 'string' && sql.includes('UPDATE documents SET course_id = NULL')) {
          expect(params).toEqual(['course-1', mockUserId]);
          movedToUncategorized = true;
          return { rowCount: 2, rows: [] };
        }
        if (typeof sql === 'string' && sql.includes('DELETE FROM courses')) {
          expect(params).toEqual(['course-1', mockUserId]);
          deletedCourse = true;
          return { rowCount: 1, rows: [] };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(authApp).delete('/api/courses/course-1');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(movedToUncategorized).toBe(true);
      expect(deletedCourse).toBe(true);
    });
  });

  describe('3. Document Filtering, Sorting & Metadata Update', () => {
    test('GET /api/documents should support courseId=uncategorized, tag, keyword, and safe sortBy/sortOrder', async () => {
      let capturedSql = '';
      let capturedParams = [];
      jest.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
        if (typeof sql === 'string' && sql.includes('SELECT COUNT(*)')) {
          return { rowCount: 1, rows: [{ total: '1' }] };
        }
        if (typeof sql === 'string' && sql.includes('SELECT id, user_id')) {
          capturedSql = sql;
          capturedParams = params;
          return {
            rowCount: 1,
            rows: [{
              id: 'doc-1',
              original_filename: '期中重點.pdf',
              tags: ['期中考'],
              course_id: null,
            }],
          };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(authApp)
        .get('/api/documents?courseId=uncategorized&tag=期中考&keyword=微積分&sortBy=file_size&sortOrder=ASC');

      expect(res.status).toBe(200);
      expect(res.body.data.items).toHaveLength(1);
      expect(capturedSql).toContain('course_id IS NULL');
      expect(capturedSql).toContain('= ANY(tags)');
      expect(capturedSql).toContain('ORDER BY file_size ASC');
      expect(capturedParams).toContain('期中考');
      expect(capturedParams).toContain('%微積分%');
    });

    test('PATCH /api/documents/:id should update courseId and tags', async () => {
      jest.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
        if (typeof sql === 'string' && sql.includes('FROM documents') && sql.includes('WHERE id = $1 AND user_id = $2')) {
          return {
            rowCount: 1,
            rows: [{
              id: 'doc-1',
              user_id: mockUserId,
              course_id: null,
              tags: [],
            }],
          };
        }
        if (typeof sql === 'string' && sql.includes('SELECT id FROM courses WHERE id = $1 AND user_id = $2')) {
          return { rowCount: 1, rows: [{ id: 'course-2' }] };
        }
        if (typeof sql === 'string' && sql.includes('UPDATE documents')) {
          expect(params[0]).toBe('course-2');
          expect(params[1]).toEqual(['第1章', '重點']);
          return {
            rowCount: 1,
            rows: [{
              id: 'doc-1',
              course_id: 'course-2',
              tags: ['第1章', '重點'],
              course_name: '計算機組織',
              course_color: '#2563eb',
            }],
          };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(authApp)
        .patch('/api/documents/doc-1')
        .send({ courseId: 'course-2', tags: '第1章, 重點' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.course_id).toBe('course-2');
      expect(res.body.data.tags).toEqual(['第1章', '重點']);
    });
  });
});
