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
  },
  
  ai: {
    apiKey: process.env.DEFAULT_AI_API_KEY || process.env.OPENAI_API_KEY || '',
    baseUrl: process.env.DEFAULT_AI_BASE_URL || process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
    model: process.env.DEFAULT_AI_MODEL || process.env.OPENAI_MODEL || 'gpt-4o-mini',
  }
};
