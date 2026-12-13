import request from 'supertest';
import { createApp } from '../src/app.js';
import { resolveAiProvider } from '../src/services/aiService.js';
import { isSafeExternalUrl } from '../src/utils/urlSafety.js';
import { config, assertProductionSecrets } from '../src/config/index.js';

describe('Security hardening', () => {
  describe('AI baseUrl SSRF / server key leak protection', () => {
    const prev = {};
    beforeEach(() => {
      prev.key = process.env.DEFAULT_AI_API_KEY;
      prev.base = process.env.DEFAULT_AI_BASE_URL;
      process.env.DEFAULT_AI_API_KEY = 'server-secret-key';
      process.env.DEFAULT_AI_BASE_URL = 'https://api.groq.com/openai/v1';
    });
    afterEach(() => {
      if (prev.key === undefined) delete process.env.DEFAULT_AI_API_KEY; else process.env.DEFAULT_AI_API_KEY = prev.key;
      if (prev.base === undefined) delete process.env.DEFAULT_AI_BASE_URL; else process.env.DEFAULT_AI_BASE_URL = prev.base;
    });

    test('server key is never sent to a user-supplied baseUrl', () => {
      const provider = resolveAiProvider({ apiKey: '', baseUrl: 'https://attacker.example.com/v1' });
      expect(provider.apiKey).toBe('server-secret-key');
      expect(provider.baseUrl).toBe('https://api.groq.com/openai/v1');
    });

    test('user key may use a public https baseUrl', () => {
      const provider = resolveAiProvider({ apiKey: 'user-key', baseUrl: 'https://api.deepseek.com/v1' });
      expect(provider.apiKey).toBe('user-key');
      expect(provider.baseUrl).toBe('https://api.deepseek.com/v1');
    });

    test('internal or non-https baseUrl is rejected', () => {
      for (const url of [
        'http://api.openai.com/v1',
        'https://localhost:3000',
        'https://127.0.0.1/v1',
        'https://169.254.169.254/latest',
        'https://10.0.0.5/v1',
        'https://192.168.1.1/v1',
        'https://[::1]/v1',
        'https://my-postgres/v1',
        'https://user:pw@api.openai.com/v1',
      ]) {
        expect(isSafeExternalUrl(url)).toBe(false);
        expect(() => resolveAiProvider({ apiKey: 'user-key', baseUrl: url })).toThrow('不允許的 AI API 端點');
      }
      expect(isSafeExternalUrl('https://generativelanguage.googleapis.com/v1beta/openai')).toBe(true);
    });
  });

  describe('CORS', () => {
    test('does not allow credentialed requests from foreign origins', async () => {
      const app = createApp();
      const res = await request(app).get('/api/health').set('Origin', 'https://evil.example.com');
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });

    test('allows origins listed in CORS_ORIGINS', async () => {
      process.env.CORS_ORIGINS = 'https://ai-lecture-organizer.onrender.com';
      try {
        const app = createApp();
        const res = await request(app).get('/api/health').set('Origin', 'https://ai-lecture-organizer.onrender.com');
        expect(res.headers['access-control-allow-origin']).toBe('https://ai-lecture-organizer.onrender.com');
      } finally {
        delete process.env.CORS_ORIGINS;
      }
    });
  });

  describe('Health endpoint', () => {
    test('does not expose environment details', async () => {
      const app = createApp();
      const res = await request(app).get('/api/health');
      expect(res.body.data.environment).toBeUndefined();
      expect(res.body.data.uptime).toBeUndefined();
    });
  });

  describe('Production secrets check', () => {
    test('refuses to start in production with the default secret', () => {
      const prevProd = config.isProduction;
      const prevSecret = process.env.SESSION_SECRET;
      const prevJwt = config.jwt.secret;
      try {
        config.isProduction = true;
        delete process.env.SESSION_SECRET;
        config.jwt.secret = 'dev_session_secret_change_in_production_min_32_chars';
        expect(() => assertProductionSecrets()).toThrow('拒絕啟動');

        process.env.SESSION_SECRET = 'a'.repeat(48);
        config.jwt.secret = 'b'.repeat(48);
        expect(() => assertProductionSecrets()).not.toThrow();
      } finally {
        config.isProduction = prevProd;
        config.jwt.secret = prevJwt;
        if (prevSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = prevSecret;
      }
    });
  });
});
