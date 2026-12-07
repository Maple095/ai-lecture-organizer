import { jest } from '@jest/globals';
import crypto from 'crypto';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { isValidEmail } from '../src/services/authService.js';
import { requireAuth } from '../src/middlewares/auth.js';
import { signJwt, verifyJwt } from '../src/utils/jwt.js';
import { saveChatMessage } from '../src/services/aiService.js';
import { pool } from '../src/db/index.js';

describe('Step 2: Authentication & User Isolation Tests', () => {
  let app;

  beforeAll(() => {
    app = createApp();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('1. Input Validation & Utility Tests', () => {
    test('isValidEmail should accurately validate email strings', () => {
      expect(isValidEmail('test@example.com')).toBe(true);
      expect(isValidEmail('student.cs@university.edu.tw')).toBe(true);
      expect(isValidEmail('invalid-email')).toBe(false);
      expect(isValidEmail('@nodomain.com')).toBe(false);
      expect(isValidEmail('')).toBe(false);
      expect(isValidEmail(null)).toBe(false);
    });
  });

  describe('2. Authentication Middleware (requireAuth)', () => {
    test('should return 401 UNAUTHORIZED if session does not exist or has no userId', () => {
      const mockReq = { session: null };
      const mockRes = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      };
      const mockNext = jest.fn();

      requireAuth(mockReq, mockRes, mockNext);

      expect(mockRes.status).toHaveBeenCalledWith(401);
      expect(mockRes.json).toHaveBeenCalledWith(expect.objectContaining({
        success: false,
        error: expect.objectContaining({ code: 'UNAUTHORIZED' }),
      }));
      expect(mockNext).not.toHaveBeenCalled();
    });

    test('should attach req.user and call next() if valid session exists', () => {
      const mockReq = {
        session: {
          userId: 'user-uuid-1234',
          userEmail: 'user@test.com',
          userDisplayName: 'Test Student',
        }
      };
      const mockRes = {};
      const mockNext = jest.fn();

      requireAuth(mockReq, mockRes, mockNext);

      expect(mockReq.user).toEqual({
        id: 'user-uuid-1234',
        email: 'user@test.com',
        displayName: 'Test Student',
      });
      expect(mockNext).toHaveBeenCalled();
    });

    test('should authenticate via Authorization: Bearer <token>', () => {
      const token = signJwt({
        sub: 'jwt-user-uuid',
        email: 'jwt@test.com',
        displayName: 'JWT Student',
      });
      const mockReq = {
        headers: { authorization: `Bearer ${token}` },
        session: null,
      };
      const mockRes = {};
      const mockNext = jest.fn();

      requireAuth(mockReq, mockRes, mockNext);

      expect(mockReq.user).toEqual({
        id: 'jwt-user-uuid',
        email: 'jwt@test.com',
        displayName: 'JWT Student',
      });
      expect(mockNext).toHaveBeenCalled();
    });

    test('should reject invalid or expired Bearer token with 401', () => {
      const expiredToken = signJwt({ sub: 'u1', email: 'a@b.com' }, -10);
      const mockReq = {
        headers: { authorization: `Bearer ${expiredToken}` },
        session: null,
      };
      const mockRes = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      };
      const mockNext = jest.fn();

      requireAuth(mockReq, mockRes, mockNext);

      expect(mockRes.status).toHaveBeenCalledWith(401);
      expect(mockNext).not.toHaveBeenCalled();
      expect(() => verifyJwt('invalid.token.value')).toThrow();
    });
  });

  describe('3. Auth API Endpoints (Integration Tests with Mocked Pool)', () => {
    test('POST /api/auth/register should reject invalid email format', async () => {
      const res = await request(app)
        .post('/api/auth/register')
        .send({ email: 'bad-email', password: 'password123', displayName: 'Student' });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('INVALID_EMAIL');
    });

    test('POST /api/auth/register should reject password shorter than 8 chars', async () => {
      const res = await request(app)
        .post('/api/auth/register')
        .send({ email: 'valid@example.com', password: '12345', displayName: 'Student' });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('INVALID_PASSWORD_LENGTH');
    });

    test('POST /api/auth/register should reject duplicate email with 409', async () => {
      jest.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
        if (typeof sql === 'string' && sql.includes('SELECT id FROM users')) {
          return { rowCount: 1, rows: [{ id: 'existing-id' }] };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(app)
        .post('/api/auth/register')
        .send({ email: 'existing@example.com', password: 'password123', displayName: 'Student' });

      expect(res.status).toBe(409);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('EMAIL_ALREADY_EXISTS');
    });

    test('POST /api/auth/register should succeed and set session cookie', async () => {
      const fakeUser = {
        id: 'new-user-uuid',
        email: 'newuser@example.com',
        display_name: 'New Student',
        created_at: new Date().toISOString(),
      };

      jest.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
        if (typeof sql === 'string' && sql.includes('SELECT id FROM users')) {
          return { rowCount: 0, rows: [] };
        }
        if (typeof sql === 'string' && sql.includes('INSERT INTO users')) {
          return { rowCount: 1, rows: [fakeUser] };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(app)
        .post('/api/auth/register')
        .send({ email: 'newuser@example.com', password: 'securePassword123!', displayName: 'New Student' });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.id).toBe(fakeUser.id);
      expect(res.body.data.email).toBe(fakeUser.email);
      expect(typeof res.body.data.token).toBe('string');
      expect(res.body.data.token.split('.').length).toBe(3);
      expect(res.headers['set-cookie']).toBeDefined();
    });

    test('POST /api/auth/login should reject wrong credentials', async () => {
      jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
        if (typeof sql === 'string' && sql.includes('SELECT id, email, password_hash')) {
          return { rowCount: 0, rows: [] };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(app)
        .post('/api/auth/login')
        .send({ email: 'notfound@example.com', password: 'wrongpassword' });

      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    });

    test('POST /api/auth/login should verify password and establish session', async () => {
      const rawPassword = 'mySecretPassword123';
      const hashedPassword = await bcrypt.hash(rawPassword, 10);
      const fakeUser = {
        id: 'user-login-uuid',
        email: 'login@example.com',
        password_hash: hashedPassword,
        display_name: 'Login Student',
      };

      jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
        if (typeof sql === 'string' && sql.includes('SELECT id, email, password_hash')) {
          return { rowCount: 1, rows: [fakeUser] };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(app)
        .post('/api/auth/login')
        .send({ email: 'login@example.com', password: rawPassword });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.id).toBe(fakeUser.id);
      expect(res.body.data.email).toBe(fakeUser.email);
      expect(typeof res.body.data.token).toBe('string');
      expect(verifyJwt(res.body.data.token).sub).toBe(fakeUser.id);
      expect(res.headers['set-cookie']).toBeDefined();
    });

    test('GET /api/auth/me should succeed with valid Bearer JWT token', async () => {
      const token = signJwt({
        sub: 'bearer-user-1',
        email: 'bearer@example.com',
        displayName: 'Bearer User',
      });
      jest.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
        if (typeof sql === 'string' && sql.includes('FROM users WHERE id = $1')) {
          expect(params[0]).toBe('bearer-user-1');
          return {
            rowCount: 1,
            rows: [{
              id: 'bearer-user-1',
              email: 'bearer@example.com',
              display_name: 'Bearer User',
              created_at: new Date().toISOString(),
            }],
          };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.id).toBe('bearer-user-1');
    });

    test('GET /api/auth/me should return 401 when no session provided', async () => {
      const res = await request(app).get('/api/auth/me');
      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    test('POST /api/auth/logout should clear session', async () => {
      const res = await request(app).post('/api/auth/logout');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    test('saveChatMessage should reject writing to another user chat session (multi-tenant isolation)', async () => {
      jest.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
        if (typeof sql === 'string' && sql.includes('FROM chat_sessions WHERE id = $1 AND user_id = $2')) {
          expect(params).toEqual(['other-user-session', 'user-a']);
          return { rowCount: 0, rows: [] };
        }
        return { rowCount: 0, rows: [] };
      });

      await expect(saveChatMessage({
        sessionId: 'other-user-session',
        userId: 'user-a',
        role: 'user',
        content: 'Unauthorized attempt',
      })).rejects.toMatchObject({
        code: 'SESSION_NOT_FOUND',
        status: 404,
      });
    });
  });

  describe('4. Forgot Password & Reset Password Tests', () => {
    test('POST /api/auth/forgot-password should reject invalid email', async () => {
      const res = await request(app)
        .post('/api/auth/forgot-password')
        .send({ email: 'not-an-email' });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('INVALID_EMAIL');
    });

    test('POST /api/auth/forgot-password should return 200 without leaking non-existent email', async () => {
      jest.spyOn(pool, 'query').mockImplementation(async () => ({ rowCount: 0, rows: [] }));

      const res = await request(app)
        .post('/api/auth/forgot-password')
        .send({ email: 'missing@example.com' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.resetToken).toBeNull();
    });

    test('POST /api/auth/forgot-password should generate reset token hash and store it', async () => {
      let insertedTokenHash = null;
      jest.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
        if (typeof sql === 'string' && sql.includes('SELECT id, email, display_name FROM users')) {
          return {
            rowCount: 1,
            rows: [{ id: 'user-reset-1', email: 'reset@example.com', display_name: 'Reset User' }],
          };
        }
        if (typeof sql === 'string' && sql.includes('INSERT INTO password_reset_tokens')) {
          insertedTokenHash = params[1];
          return { rowCount: 1, rows: [] };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(app)
        .post('/api/auth/forgot-password')
        .send({ email: 'reset@example.com' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(typeof res.body.data.resetToken).toBe('string');
      expect(res.body.data.resetToken.length).toBe(32);
      const expectedHash = crypto.createHash('sha256').update(res.body.data.resetToken).digest('hex');
      expect(insertedTokenHash).toBe(expectedHash);
    });

    test('POST /api/auth/reset-password should reject invalid or expired token', async () => {
      jest.spyOn(pool, 'query').mockImplementation(async () => ({ rowCount: 0, rows: [] }));

      const res = await request(app)
        .post('/api/auth/reset-password')
        .send({
          email: 'reset@example.com',
          token: 'invalid-token',
          newPassword: 'newSecurePassword123',
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('INVALID_OR_EXPIRED_RESET_TOKEN');
    });

    test('POST /api/auth/reset-password should update password hash and mark token used', async () => {
      let updatedPasswordHash = null;
      let markedUsed = false;
      jest.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
        if (typeof sql === 'string' && sql.includes('FROM password_reset_tokens t')) {
          return {
            rowCount: 1,
            rows: [{ token_id: 'tok-1', user_id: 'user-reset-1' }],
          };
        }
        if (typeof sql === 'string' && sql.includes('UPDATE users SET password_hash')) {
          updatedPasswordHash = params[0];
          return { rowCount: 1, rows: [] };
        }
        if (typeof sql === 'string' && sql.includes('UPDATE password_reset_tokens SET used_at')) {
          markedUsed = true;
          return { rowCount: 1, rows: [] };
        }
        return { rowCount: 0, rows: [] };
      });

      const res = await request(app)
        .post('/api/auth/reset-password')
        .send({
          email: 'reset@example.com',
          token: 'valid-reset-token',
          newPassword: 'newSecurePassword123',
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.reset).toBe(true);
      expect(updatedPasswordHash).toBeTruthy();
      expect(await bcrypt.compare('newSecurePassword123', updatedPasswordHash)).toBe(true);
      expect(markedUsed).toBe(true);
    });
  });
});
