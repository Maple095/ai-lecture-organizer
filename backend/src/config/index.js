import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 載入 backend 根目錄之 .env
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

export const config = {
  env: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT, 10) || 3000,
  isProduction: process.env.NODE_ENV === 'production',
  
  db: {
    connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/lecture_db',
    ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : false,
    max: parseInt(process.env.PGMAX, 10) || 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
  },
  
  session: {
    secret: process.env.SESSION_SECRET || 'dev_session_secret_change_in_production_min_32_chars',
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 天
  },

  jwt: {
    secret: process.env.JWT_SECRET || process.env.SESSION_SECRET || 'dev_session_secret_change_in_production_min_32_chars',
    expiresInSeconds: 7 * 24 * 60 * 60, // 7 天
  },
  
  storage: {
    driver: process.env.STORAGE_DRIVER || 'local',
    localDir: path.resolve(process.env.LOCAL_STORAGE_DIR || path.join(__dirname, '../../storage')),
    // STORAGE_DRIVER=s3 時使用（AWS S3、Cloudflare R2、MinIO 皆相容）
    s3: {
      bucket: process.env.S3_BUCKET || '',
      region: process.env.S3_REGION || 'auto',
      endpoint: process.env.S3_ENDPOINT || '',
      accessKeyId: process.env.S3_ACCESS_KEY_ID || '',
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || '',
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
      prefix: process.env.S3_PREFIX || '',
      signedUrlTtlSeconds: parseInt(process.env.S3_SIGNED_URL_TTL, 10) || 300,
    },
  },
  
  // 背景工作佇列（OCR、影片轉錄）
  jobs: {
    // 免費方案只有一個 Web 服務時，由 Web 行程順便處理佇列；另開 Render Background Worker 後設為 false
    runInProcess: process.env.RUN_WORKER_IN_PROCESS !== 'false',
    pollIntervalMs: parseInt(process.env.WORKER_POLL_INTERVAL_MS, 10) || 2000,
    // 工作超過這個時間沒有完成，視為 worker 已當機，交給其他 worker 重跑
    staleAfterMs: parseInt(process.env.WORKER_STALE_AFTER_MS, 10) || 30 * 60 * 1000,
    maxAttempts: parseInt(process.env.JOB_MAX_ATTEMPTS, 10) || 3,
    encryptionKey:
      process.env.JOB_ENCRYPTION_KEY ||
      process.env.JWT_SECRET ||
      process.env.SESSION_SECRET ||
      'dev_session_secret_change_in_production_min_32_chars',
  },

  // 語意搜尋（pgvector）：向量嵌入只使用伺服器設定的金鑰與端點，不接受前端傳入
  embedding: {
    apiKey: process.env.EMBEDDING_API_KEY || process.env.DEFAULT_AI_API_KEY || process.env.OPENAI_API_KEY || '',
    baseUrl: process.env.EMBEDDING_BASE_URL || process.env.DEFAULT_AI_BASE_URL || process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
    model: process.env.EMBEDDING_MODEL || 'text-embedding-3-small',
    dimensions: parseInt(process.env.EMBEDDING_DIMENSIONS, 10) || 768,
    batchSize: parseInt(process.env.EMBEDDING_BATCH_SIZE, 10) || 64,
    disabled: process.env.SEMANTIC_SEARCH === 'off',
  },

  // 使用量配額（0 代表不限制）
  quotas: {
    // 使用伺服器預設 AI 金鑰時，每位使用者每天可呼叫次數；自帶金鑰不受限
    aiDailyServerKey: parseInt(process.env.AI_DAILY_QUOTA ?? '50', 10) || 0,
    // 每位使用者講義總容量（MB）
    storageMb: parseInt(process.env.STORAGE_QUOTA_MB ?? '500', 10) || 0,
  },

  ai: {
    apiKey: process.env.DEFAULT_AI_API_KEY || process.env.OPENAI_API_KEY || '',
    baseUrl: process.env.DEFAULT_AI_BASE_URL || process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
    model: process.env.DEFAULT_AI_MODEL || process.env.OPENAI_MODEL || 'gpt-4o-mini',
  }
};

// ★ 安全修正：正式環境必須自行設定簽章密鑰。
// 預設值寫在公開的 repo 上，任何人都能用它偽造登入 Session 與 JWT。
const DEFAULT_SECRET = 'dev_session_secret_change_in_production_min_32_chars';
export function assertProductionSecrets() {
  if (!config.isProduction) return;
  const problems = [];
  if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET === DEFAULT_SECRET || process.env.SESSION_SECRET.length < 32) {
    problems.push('SESSION_SECRET 未設定或長度不足 32 字元');
  }
  if (config.jwt.secret === DEFAULT_SECRET || config.jwt.secret.length < 32) {
    problems.push('JWT_SECRET（或 SESSION_SECRET）未設定或長度不足 32 字元');
  }
  if (problems.length > 0) {
    throw new Error(`[Config] 正式環境設定不安全，拒絕啟動：${problems.join('；')}`);
  }
}
