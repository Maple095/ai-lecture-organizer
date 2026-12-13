import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import path from 'path';
import { fileURLToPath } from 'url';
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import { pool } from './db/index.js';
import { config } from './config/index.js';
import { requestLogger } from './middlewares/logger.js';
import { notFoundHandler, globalErrorHandler } from './middlewares/errorHandler.js';
import healthRouter from './routes/health.js';
import authRouter from './routes/auth.js';
import coursesRouter from './routes/courses.js';
import documentsRouter from './routes/documents.js';
import searchRouter from './routes/search.js';
import chatRouter from './routes/chat.js';
import analyticsRouter from './routes/analytics.js';
import notebooksRouter from './routes/notebooks.js';
import reviewsRouter from './routes/reviews.js';
import usageRouter from './routes/usage.js';
import { courseSharesRouter, publicSharesRouter } from './routes/shares.js';
import { AI_FEATURES, aiUsageMiddleware } from './middlewares/aiQuota.js';
import { requireAuth } from './middlewares/auth.js';
import { authLimiter, passwordResetLimiter, aiLimiter, publicShareLimiter } from './middlewares/rateLimit.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createApp(options = {}) {
  const app = express();

  // ★ 關鍵修正 1：Render 反向代理信任（解決生產環境 Session Cookie 無法寫入問題）
  if (config.isProduction) {
    app.set('trust proxy', 1);
  }

  // 1. 安全防護標頭 (Helmet)
  app.use(helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
  }));

  // 2. CORS 跨域設定
  // ★ 安全修正：只允許自己的網域帶憑證呼叫 API（原本 origin: true 會信任所有網站）
  //   CORS_ORIGINS 以逗號分隔，例如 https://ai-lecture-organizer.onrender.com
  //   前端與後端同網域部署時，瀏覽器的同源請求不受 CORS 限制，不需另外設定。
  const allowedOrigins = (process.env.CORS_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  if (!config.isProduction) {
    allowedOrigins.push('http://localhost:5173', 'http://127.0.0.1:5173');
  }
  app.use(cors({
    origin(origin, callback) {
      // 沒有 Origin 標頭（同源請求、curl、健康檢查）直接放行
      if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
      return callback(null, false);
    },
    credentials: true,
  }));

  // 3. 請求解析
  // 一般 JSON 請求上限 2MB（原本 20MB 容易被用來耗盡記憶體；檔案上傳走 multer，不受此限制）
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));

  // 4. Session 狀態管理 (express-session + connect-pg-simple)
  if (options.testUser) {
    app.use((req, res, next) => {
      req.session = {
        userId: options.testUser.id,
        userEmail: options.testUser.email,
        userDisplayName: options.testUser.displayName,
      };
      next();
    });
  } else {
    let sessionStore;
    if (options.sessionStore) {
      sessionStore = options.sessionStore;
    } else if (config.env === 'test' && !process.env.USE_PG_SESSION_TEST) {
      sessionStore = new session.MemoryStore();
    } else {
      const PgSession = connectPgSimple(session);
      sessionStore = new PgSession({
        pool,
        tableName: 'session',
        createTableIfMissing: false,
      });
    }

    app.use(session({
      name: 'lecture_sid',
      store: sessionStore,
      secret: config.session.secret,
      resave: false,
      saveUninitialized: false,
      cookie: {
        httpOnly: true,
        secure: config.isProduction, // 搭配 trust proxy 正常運作
        sameSite: 'lax',
        maxAge: config.session.maxAge,
      }
    }));
  }

  // 5. 脫敏請求日誌
  if (config.env !== 'test') {
    app.use(requestLogger);
  }

  // 6. 核心業務路由
  app.use('/api/health', healthRouter);
  // ★ 安全修正：速率限制（防止暴力破解、濫發信件與灌爆 AI 額度）
  app.use(['/api/auth/login', '/api/auth/register'], authLimiter);
  app.use(['/api/auth/forgot-password', '/api/auth/reset-password'], passwordResetLimiter);
  app.use(['/api/chat', '/api/analytics'], (req, res, next) => (req.method === 'GET' ? next() : aiLimiter(req, res, next)));

  // AI 使用量紀錄與伺服器金鑰每日配額（只比對完整路徑，不影響其他端點）
  for (const [routePath, feature] of Object.entries(AI_FEATURES)) {
    app.post(routePath, requireAuth, aiUsageMiddleware(feature));
  }

  app.use('/api/auth', authRouter);
  app.use('/api/courses/:courseId/shares', courseSharesRouter);
  app.use('/api/courses', coursesRouter);
  app.use('/api/documents', documentsRouter);
  app.use('/api/search', searchRouter);
  app.use('/api/chat', chatRouter);
  app.use('/api/analytics', analyticsRouter);
  app.use('/api/notebooks', notebooksRouter);
  app.use('/api/reviews', reviewsRouter);
  app.use('/api/usage', usageRouter);
  app.use('/api/public/shares', publicShareLimiter, publicSharesRouter);

  // ★ 關鍵修正 2：API 路由未匹配攔截（確保 /api/* 的 404 不會誤導向前端 HTML）
  app.all('/api/*', notFoundHandler);

  // ★ 關鍵修正 3：託管前端 Vite 打包後的 dist 靜態資源並啟用 SPA Fallback
  const frontendDistPath = path.resolve(__dirname, '../../frontend/dist');

  if (config.isProduction) {
    app.use(express.static(frontendDistPath));

    // 非 /api 的頁面路由全數轉導給前端 SPA 處理
    app.get('*', (req, res) => {
      res.sendFile(path.join(frontendDistPath, 'index.html'));
    });
  } else {
    // 開發或測試環境下若未匹配路由，由 notFoundHandler 統一回傳 404
    app.use(notFoundHandler);
  }

  // 8. 全域錯誤處理
  app.use(globalErrorHandler);

  return app;
}