import { pool, query } from './index.js';
import { config } from '../config/index.js';

export const ddl = `
-- 啟用 UUID 擴充
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. 系統管理資料表: session (由 connect-pg-simple 自動維護)
CREATE TABLE IF NOT EXISTS "session" (
  "sid" varchar NOT NULL COLLATE "default" PRIMARY KEY,
  "sess" json NOT NULL,
  "expire" timestamp(6) NOT NULL
);
CREATE INDEX IF NOT EXISTS "IDX_session_expire" ON "session" ("expire");

-- 2. 系統管理資料表: storage_cleanup_jobs (持久化孤兒檔案清理表，Phase1v5.6 規範)
CREATE TABLE IF NOT EXISTS "storage_cleanup_jobs" (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "storage_path" varchar(512) NOT NULL,
  "reason" varchar(100) NOT NULL,
  "status" varchar(30) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  "worker_id" varchar(64),
  "lease_timeout_at" timestamp with time zone,
  "retry_count" integer NOT NULL DEFAULT 0,
  "next_retry_at" timestamp with time zone NOT NULL DEFAULT NOW(),
  "error_message" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT NOW(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS "idx_cleanup_jobs_queue" ON "storage_cleanup_jobs"("status", "next_retry_at", "lease_timeout_at");

-- 3. 業務資料表: users
CREATE TABLE IF NOT EXISTS "users" (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "email" varchar(255) UNIQUE NOT NULL,
  "password_hash" varchar(255) NOT NULL,
  "display_name" varchar(100) NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT NOW(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT NOW()
);

-- 4. 業務資料表: courses (複合 UNIQUE 供多租戶外鍵約束)
CREATE TABLE IF NOT EXISTS "courses" (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "name" varchar(255) NOT NULL,
  "code" varchar(50),
  "description" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT NOW(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT NOW(),
  CONSTRAINT "uq_courses_id_user_id" UNIQUE ("id", "user_id")
);
CREATE INDEX IF NOT EXISTS "idx_courses_user_id" ON "courses"("user_id");

-- 5. 業務資料表: documents (複合外鍵修正 + 租約管理)
CREATE TABLE IF NOT EXISTS "documents" (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "course_id" uuid,
  "original_filename" varchar(255) NOT NULL,
  "storage_path" varchar(512) NOT NULL,
  "file_size" integer NOT NULL,
  "mime_type" varchar(127) NOT NULL,
  "file_extension" varchar(10) NOT NULL,
  "checksum_sha256" varchar(64) NOT NULL,
  "status" varchar(30) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'cancelled')),
  "worker_id" varchar(64),
  "lease_timeout_at" timestamp with time zone,
  "processing_started_at" timestamp with time zone,
  "next_retry_at" timestamp with time zone,
  "retry_count" integer NOT NULL DEFAULT 0,
  "reprocess_count" integer NOT NULL DEFAULT 0,
  "processing_version" integer NOT NULL DEFAULT 1,
  "chunking_version" integer NOT NULL DEFAULT 1,
  "parser_type" varchar(30),
  "parser_version" varchar(30),
  "error_message" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT NOW(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT NOW(),
  CONSTRAINT "uq_documents_id_user_id" UNIQUE ("id", "user_id"),
  CONSTRAINT "fk_documents_course_user" FOREIGN KEY ("course_id", "user_id") REFERENCES "courses"("id", "user_id") ON DELETE SET NULL (course_id)
);
CREATE INDEX IF NOT EXISTS "idx_documents_user_id" ON "documents"("user_id");
CREATE INDEX IF NOT EXISTS "idx_documents_course_id" ON "documents"("course_id");
CREATE INDEX IF NOT EXISTS "idx_documents_claim_queue" ON "documents"("status", "retry_count", "next_retry_at");
CREATE INDEX IF NOT EXISTS "idx_documents_reaper" ON "documents"("status", "lease_timeout_at", "retry_count");

-- 6. 業務資料表: document_chunks (含唯一約束與全文檢索 GIN 索引)
CREATE TABLE IF NOT EXISTS "document_chunks" (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "document_id" uuid NOT NULL REFERENCES "documents"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "chunk_index" integer NOT NULL,
  "content" text NOT NULL,
  "source_location" jsonb NOT NULL,
  "chunking_version" integer NOT NULL DEFAULT 1,
  "search_vector" tsvector NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT NOW(),
  CONSTRAINT "uq_chunks_doc_chunk_idx" UNIQUE ("document_id", "chunk_index")
);
CREATE INDEX IF NOT EXISTS "idx_chunks_document_id" ON "document_chunks"("document_id");
CREATE INDEX IF NOT EXISTS "idx_chunks_user_id" ON "document_chunks"("user_id");
CREATE INDEX IF NOT EXISTS "idx_chunks_search_vector" ON "document_chunks" USING GIN("search_vector");

-- 7. 業務資料表: document_summaries
CREATE TABLE IF NOT EXISTS "document_summaries" (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "document_id" uuid NOT NULL REFERENCES "documents"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "summary_text" text NOT NULL,
  "key_points" jsonb,
  "model_provider" varchar(50) NOT NULL,
  "model_name" varchar(100) NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT NOW(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS "idx_summaries_document_id" ON "document_summaries"("document_id");

-- 8. 業務資料表: notes (個人筆記系統，含樂觀鎖 version)
CREATE TABLE IF NOT EXISTS "notes" (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "course_id" uuid,
  "document_id" uuid,
  "title" varchar(255) NOT NULL,
  "content" text NOT NULL DEFAULT '',
  "version" integer NOT NULL DEFAULT 1,
  "created_at" timestamp with time zone NOT NULL DEFAULT NOW(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT NOW(),
  CONSTRAINT "fk_notes_course_user" FOREIGN KEY ("course_id", "user_id") REFERENCES "courses"("id", "user_id") ON DELETE SET NULL (course_id),
  CONSTRAINT "fk_notes_document_user" FOREIGN KEY ("document_id", "user_id") REFERENCES "documents"("id", "user_id") ON DELETE SET NULL (document_id)
);
CREATE INDEX IF NOT EXISTS "idx_notes_user_id" ON "notes"("user_id");
CREATE INDEX IF NOT EXISTS "idx_notes_course_id" ON "notes"("course_id");
CREATE INDEX IF NOT EXISTS "idx_notes_document_id" ON "notes"("document_id");

-- 9. 業務資料表: chat_sessions
CREATE TABLE IF NOT EXISTS "chat_sessions" (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "document_id" uuid REFERENCES "documents"("id") ON DELETE SET NULL,
  "title" varchar(255) NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT NOW(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT NOW(),
  CONSTRAINT "uq_chat_sessions_id_user_id" UNIQUE ("id", "user_id")
);
CREATE INDEX IF NOT EXISTS "idx_chat_sessions_user_id" ON "chat_sessions"("user_id");

-- 10. 業務資料表: chat_messages
CREATE TABLE IF NOT EXISTS "chat_messages" (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "session_id" uuid NOT NULL REFERENCES "chat_sessions"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "role" varchar(20) NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  "content" text NOT NULL,
  "source_chunks" jsonb,
  "created_at" timestamp with time zone NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS "idx_chat_messages_session_id" ON "chat_messages"("session_id");

-- 11. 業務資料表: password_reset_tokens (忘記密碼一次性重設權杖)
CREATE TABLE IF NOT EXISTS "password_reset_tokens" (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "token_hash" varchar(64) NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "used_at" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS "idx_password_reset_tokens_user_id" ON "password_reset_tokens"("user_id");
CREATE INDEX IF NOT EXISTS "idx_password_reset_tokens_hash" ON "password_reset_tokens"("token_hash");

-- Phase 2 模組 2 冪等欄位擴充：課程色彩標籤與文件標籤陣列
ALTER TABLE "courses" ADD COLUMN IF NOT EXISTS "color" varchar(20) NOT NULL DEFAULT '#2563eb';
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "tags" text[] NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS "idx_documents_tags" ON "documents" USING GIN("tags");

-- Phase 2 模組 3 冪等欄位擴充：頁數、OCR 使用標記與解析進度
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "page_count" integer;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "ocr_used" boolean NOT NULL DEFAULT false;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "processing_progress" integer NOT NULL DEFAULT 0;

-- Phase 2 架構優化：PostgreSQL BYTEA 檔案持久化（防 Render 臨時磁碟重置遺失）
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "file_data" BYTEA;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "mime_type" VARCHAR(100);
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "file_size" INTEGER;

-- Phase 2 模組 4 冪等欄位擴充：Chunk 頁碼欄位與索引（支援精確引用跳轉）
ALTER TABLE "document_chunks" ADD COLUMN IF NOT EXISTS "page_number" integer;
CREATE INDEX IF NOT EXISTS "idx_chunks_page_number" ON "document_chunks"("document_id", "page_number");

-- Phase 2 影片匯入與時間戳記冪等欄位擴充
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "file_type" varchar(30);
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "media_type" varchar(30);
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "source_url" text;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "youtube_video_id" varchar(32);
ALTER TABLE "document_chunks" ADD COLUMN IF NOT EXISTS "timestamp_seconds" integer;

-- Phase 3 考古題考點熱力圖與跨課程知識關聯圖譜擴充
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "doc_category" text DEFAULT 'lecture';
ALTER TABLE "document_chunks" ADD COLUMN IF NOT EXISTS "exam_hit_count" integer DEFAULT 0;
ALTER TABLE "document_chunks" ADD COLUMN IF NOT EXISTS "matched_exam_titles" text[] DEFAULT '{}';

CREATE TABLE IF NOT EXISTS "concept_graphs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "course_id" uuid REFERENCES "courses"("id") ON DELETE CASCADE,
  "nodes_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "edges_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_concept_graphs_user_course" ON "concept_graphs"("user_id", "course_id");

-- 學習筆記引用來源 JSONB 欄位（支援點擊 [來源 N] 跳轉原文）
ALTER TABLE "notes" ADD COLUMN IF NOT EXISTS "sources_json" jsonb NOT NULL DEFAULT '[]'::jsonb;

-- GoodNotes 風格多頁向量手寫筆記本資料表
CREATE TABLE IF NOT EXISTS "notebooks" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "course_id" uuid REFERENCES "courses"("id") ON DELETE SET NULL,
  "title" varchar(255) NOT NULL,
  "cover_color" varchar(30) NOT NULL DEFAULT '#2563eb',
  "paper_template" varchar(30) NOT NULL DEFAULT 'lined',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_notebooks_user_id" ON "notebooks"("user_id");

CREATE TABLE IF NOT EXISTS "notebook_pages" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "notebook_id" uuid NOT NULL REFERENCES "notebooks"("id") ON DELETE CASCADE,
  "page_order" integer NOT NULL DEFAULT 1,
  "paper_template" varchar(30) NOT NULL DEFAULT 'lined',
  "strokes_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "text_blocks_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_notebook_pages_notebook_id" ON "notebook_pages"("notebook_id", "page_order");

-- 筆記頁面綁定講義／PDF 背景頁欄位
ALTER TABLE "notebook_pages" ADD COLUMN IF NOT EXISTS "background_doc_id" uuid REFERENCES "documents"("id") ON DELETE SET NULL;
ALTER TABLE "notebook_pages" ADD COLUMN IF NOT EXISTS "background_page_number" integer;
ALTER TABLE "notebook_pages" ADD COLUMN IF NOT EXISTS "background_image_url" text;

-- 隔離手寫筆記本專用底圖資產（不出現在講義列表、不執行 OCR 與 RAG 切片）
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "is_notebook_asset" boolean DEFAULT false;

-- 考前大抄 (A4 考前急救單) 資料表
CREATE TABLE IF NOT EXISTS "cheat_sheets" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "course_id" uuid REFERENCES "courses"("id") ON DELETE CASCADE,
  "title" varchar(255) NOT NULL,
  "subtitle" text DEFAULT '',
  "focus_mode" varchar(30) NOT NULL DEFAULT 'comprehensive',
  "sections_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_cheat_sheets_user_course" ON "cheat_sheets"("user_id", "course_id");

-- 進階功能：PostgreSQL 背景工作佇列（OCR、影片轉錄移出 Web 行程，伺服器重啟後可接續）
CREATE TABLE IF NOT EXISTS "processing_jobs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "job_type" varchar(50) NOT NULL DEFAULT 'process_document',
  "document_id" uuid REFERENCES "documents"("id") ON DELETE CASCADE,
  "user_id" uuid REFERENCES "users"("id") ON DELETE CASCADE,
  "status" varchar(20) NOT NULL DEFAULT 'queued',
  "attempts" integer NOT NULL DEFAULT 0,
  "max_attempts" integer NOT NULL DEFAULT 3,
  "run_after" timestamptz NOT NULL DEFAULT now(),
  "locked_at" timestamptz,
  "locked_by" varchar(100),
  "payload_encrypted" text,
  "last_error" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "finished_at" timestamptz
);
CREATE INDEX IF NOT EXISTS "idx_processing_jobs_queue" ON "processing_jobs"("status", "run_after");
CREATE INDEX IF NOT EXISTS "idx_processing_jobs_document" ON "processing_jobs"("document_id");

-- 進階功能：SM-2 間隔複習（記憶卡與錯題依遺忘曲線排程）
CREATE TABLE IF NOT EXISTS "review_cards" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "course_id" uuid REFERENCES "courses"("id") ON DELETE SET NULL,
  "document_id" uuid REFERENCES "documents"("id") ON DELETE SET NULL,
  "card_type" varchar(20) NOT NULL DEFAULT 'flashcard',
  "front" text NOT NULL,
  "back" text NOT NULL DEFAULT '',
  "source_doc" varchar(255),
  "page_number" integer,
  "front_hash" varchar(64) NOT NULL,
  "ease_factor" real NOT NULL DEFAULT 2.5,
  "interval_days" integer NOT NULL DEFAULT 0,
  "repetitions" integer NOT NULL DEFAULT 0,
  "lapses" integer NOT NULL DEFAULT 0,
  "due_at" timestamptz NOT NULL DEFAULT now(),
  "last_reviewed_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "uq_review_cards_user_front" UNIQUE ("user_id", "card_type", "front_hash")
);
CREATE INDEX IF NOT EXISTS "idx_review_cards_due" ON "review_cards"("user_id", "due_at");

CREATE TABLE IF NOT EXISTS "review_logs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "card_id" uuid NOT NULL REFERENCES "review_cards"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "grade" smallint NOT NULL CHECK (grade BETWEEN 0 AND 5),
  "interval_days" integer NOT NULL,
  "ease_factor" real NOT NULL,
  "reviewed_at" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_review_logs_user_time" ON "review_logs"("user_id", "reviewed_at");

-- 進階功能：AI 使用量紀錄（儀表板與伺服器金鑰每日配額）
CREATE TABLE IF NOT EXISTS "ai_usage_events" (
  "id" bigserial PRIMARY KEY,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "feature" varchar(50) NOT NULL,
  "used_server_key" boolean NOT NULL DEFAULT true,
  "status_code" smallint,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_ai_usage_user_time" ON "ai_usage_events"("user_id", "created_at");

-- 進階功能：課程唯讀分享連結（只存 token 的 SHA-256，不存明文）
CREATE TABLE IF NOT EXISTS "course_shares" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "course_id" uuid NOT NULL REFERENCES "courses"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "token_hash" varchar(64) NOT NULL UNIQUE,
  "allow_download" boolean NOT NULL DEFAULT true,
  "view_count" integer NOT NULL DEFAULT 0,
  "expires_at" timestamptz,
  "revoked_at" timestamptz,
  "last_viewed_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_course_shares_course" ON "course_shares"("course_id", "user_id");
`;

/**
 * 語意搜尋用的 pgvector 資料表。資料庫沒有安裝 vector 擴充套件時只記錄警告，
 * 系統自動退回原本的全文檢索，不影響其他功能。
 */
export async function runVectorMigration(dimensions = config.embedding.dimensions) {
  const dims = Math.max(1, Math.min(2000, parseInt(dimensions, 10) || 768));
  try {
    await query('CREATE EXTENSION IF NOT EXISTS vector;');
    await query(`
      CREATE TABLE IF NOT EXISTS "chunk_embeddings" (
        "chunk_id" uuid PRIMARY KEY REFERENCES "document_chunks"("id") ON DELETE CASCADE,
        "document_id" uuid NOT NULL REFERENCES "documents"("id") ON DELETE CASCADE,
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "model" varchar(100) NOT NULL,
        "embedding" vector(${dims}) NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS "idx_chunk_embeddings_user" ON "chunk_embeddings"("user_id");
      CREATE INDEX IF NOT EXISTS "idx_chunk_embeddings_document" ON "chunk_embeddings"("document_id");
      CREATE INDEX IF NOT EXISTS "idx_chunk_embeddings_hnsw" ON "chunk_embeddings" USING hnsw ("embedding" vector_cosine_ops);
    `);
    console.log(`[Migration] pgvector ready (dimensions=${dims}).`);
    return true;
  } catch (err) {
    console.warn('[Migration] pgvector unavailable, semantic search disabled:', err.message);
    return false;
  }
}

export async function runMigration() {
  console.log('[Migration] Starting database migration...');
  try {
    await query(ddl);
    console.log('[Migration] All 10 database tables and indexes migrated successfully.');
    await runVectorMigration();
    return true;
  } catch (err) {
    console.error('[Migration Error] Migration failed:', err.message);
    throw err;
  }
}

// 若直接執行此腳本 (node src/db/migrate.js)
if (process.argv[1] && process.argv[1].endsWith('migrate.js')) {
  runMigration()
    .then(() => {
      console.log('[Migration] Done.');
      process.exit(0);
    })
    .catch((err) => {
      console.error('[Migration Error]', err);
      process.exit(1);
    });
}
