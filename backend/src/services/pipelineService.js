import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { pool, query } from '../db/index.js';
import { storageAdapter } from '../storage/index.js';
import { getParserForFile } from '../parsers/index.js';
import { MEDIA_EXTENSIONS, MAX_FILE_SIZE_BYTES } from './documentService.js';
import { parseMediaFile } from './mediaParser.js';
import { splitIntoChunks } from './chunkingService.js';
import { tokenizeChinese2Gram } from './searchService.js';

function streamSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    let size = 0;
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => {
      hash.update(chunk);
      size += chunk.length;
    });
    stream.on('error', reject);
    stream.on('end', () => resolve({ checksum: hash.digest('hex'), size }));
  });
}

/**
 * 執行講義解析、切分與 Chunks 入庫流程
 * @param {string} documentId
 * @returns {Promise<{ success: boolean, chunkCount: number, parserType: string }>}
 */
export async function processDocument(documentId, options = {}) {
  const client = await pool.connect();

  try {
    // 1. 鎖定並取得文件記錄
    await client.query('BEGIN');
    const docSql = `
      SELECT id, user_id, original_filename, storage_path, file_extension,
             mime_type, checksum_sha256, status, processing_version
      FROM documents
      WHERE id = $1
      FOR UPDATE;
    `;
    const docRes = await client.query(docSql, [documentId]);
    if (docRes.rowCount === 0) {
      throw new Error(`DOCUMENT_NOT_FOUND: Document ${documentId} does not exist`);
    }

    const doc = docRes.rows[0];

    // 更新為 processing
    await client.query(
      `UPDATE documents SET status = 'processing', processing_started_at = NOW(), processing_progress = 0, error_message = NULL, updated_at = NOW() WHERE id = $1;`,
      [documentId]
    );
    await client.query('COMMIT');

    const ext = (doc.file_extension || path.extname(doc.original_filename || '')).toLowerCase();
    const isMedia = Boolean(MEDIA_EXTENSIONS[ext]);

    // 2~4. 自儲存層載入實體檔案、驗證 SHA-256、解析內容
    //      （大型影音檔採串流驗證，避免 500MB 塞爆記憶體；S3 模式會先下載到暫存檔）
    const onProgress = ({ current, total }) => {
      const pct = total > 0 ? Math.min(95, Math.round((current / total) * 95)) : 0;
      query('UPDATE documents SET processing_progress = $1 WHERE id = $2;', [pct, doc.id]).catch(() => {});
    };

    let buffer = null;
    let fileSize = 0;
    let parseResult;

    if (isMedia) {
      const handled = await storageAdapter.withLocalFile(doc.storage_path, async (localPath) => {
        const statRes = await streamSha256(localPath);
        fileSize = statRes.size;
        if (statRes.checksum !== doc.checksum_sha256) {
          throw new Error(`FILE_CORRUPTED: SHA-256 mismatch (expected: ${doc.checksum_sha256}, actual: ${statRes.checksum})`);
        }
        return parseMediaFile(localPath, {
          filename: doc.original_filename,
          onProgress,
          apiKey: options.apiKey || null,
          baseUrl: options.baseUrl || null,
        });
      });
      if (!handled) {
        throw new Error(`FILE_NOT_FOUND: Physical media file missing at ${doc.storage_path}`);
      }
      parseResult = handled.result;
    } else {
      buffer = await storageAdapter.readFile(doc.storage_path);
      if (!buffer) {
        const binRes = await query('SELECT file_data FROM documents WHERE id = $1;', [documentId]);
        const dbData = binRes.rows[0]?.file_data;
        if (!dbData) {
          throw new Error(`FILE_NOT_FOUND: Physical file missing at ${doc.storage_path}`);
        }
        buffer = Buffer.isBuffer(dbData) ? dbData : Buffer.from(dbData);
      }
      fileSize = buffer.length;
      const computedHash = crypto.createHash('sha256').update(buffer).digest('hex');
      if (computedHash !== doc.checksum_sha256) {
        throw new Error(`FILE_CORRUPTED: SHA-256 mismatch (expected: ${doc.checksum_sha256}, actual: ${computedHash})`);
      }
      parseResult = await getParserForFile(doc.file_extension, doc.mime_type).parse(buffer, {
        documentId: doc.id,
        userId: doc.user_id,
        filename: doc.original_filename,
        onProgress,
      });
    }

    const pageCount = parseResult.metadata?.pageCount ?? parseResult.metadata?.slideCount ?? null;
    const ocrUsed = Boolean(parseResult.metadata?.ocrUsed);

    // 5. 文字標準化與 Chunking 切分 (保留 Source Location)
    const chunks = splitIntoChunks(parseResult.sections, {
      chunkSize: 500,
      overlap: 50,
      maxChunks: 1000,
    });

    // 6. 原子交易寫入 Chunks 與更新狀態
    await client.query('BEGIN');

    // 刪除舊 Chunks (MVCC 保證提交前外部搜尋無損)
    await client.query('DELETE FROM document_chunks WHERE document_id = $1;', [doc.id]);

    // 批次寫入新 Chunks，同時生成中文 2-gram search_vector、頁碼與時間戳記定位
    const insertChunkSql = `
      INSERT INTO document_chunks (
        document_id, user_id, chunk_index, content, source_location, page_number, timestamp_seconds, chunking_version, search_vector
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, 1, to_tsvector('simple', $8));
    `;

    for (const chunk of chunks) {
      const tokens = tokenizeChinese2Gram(chunk.content).join(' ');
      const pageNumber = chunk.sourceLocation?.pageNumber ?? chunk.sourceLocation?.slideNumber ?? null;
      const startSeconds = chunk.sourceLocation?.startSeconds;
      await client.query(insertChunkSql, [
        doc.id,
        doc.user_id,
        chunk.chunkIndex,
        chunk.content,
        JSON.stringify(chunk.sourceLocation),
        Number.isInteger(pageNumber) ? pageNumber : null,
        Number.isFinite(startSeconds) ? Math.floor(startSeconds) : null,
        tokens,
      ]);
    }

    // 更新文件狀態為 completed（大型影音不寫入 BYTEA，避免資料庫膨脹）
    const dbBuffer = storageAdapter.kind === 'local' && (!isMedia || fileSize <= MAX_FILE_SIZE_BYTES) ? buffer : null;
    const updateDocSql = `
      UPDATE documents
      SET status = 'completed',
          parser_type = $1,
          parser_version = $2,
          chunking_version = 1,
          error_message = NULL,
          page_count = $4,
          ocr_used = $5,
          processing_progress = 100,
          file_data = COALESCE(file_data, $6),
          mime_type = COALESCE(mime_type, $7),
          file_size = COALESCE(file_size, $8),
          updated_at = NOW()
      WHERE id = $3 AND status = 'processing';
    `;
    const updateRes = await client.query(updateDocSql, [
      parseResult.parserType,
      parseResult.parserVersion,
      doc.id,
      pageCount,
      ocrUsed,
      dbBuffer,
      doc.mime_type || null,
      fileSize,
    ]);

    if (updateRes.rowCount !== 1) {
      throw new Error(`CONCURRENT_MUTATION: Document state changed concurrently`);
    }

    await client.query('COMMIT');

    return {
      success: true,
      chunkCount: chunks.length,
      parserType: parseResult.parserType,
      pageCount,
      ocrUsed,
    };
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {}

    // 記錄失敗狀態至資料庫
    try {
      await query(
        `UPDATE documents SET status = 'failed', error_message = $1, updated_at = NOW() WHERE id = $2;`,
        [err.message, documentId]
      );
    } catch {}

    console.error(`[Pipeline Error] Failed to process document ${documentId}:`, err.message);
    throw err;
  } finally {
    client.release();
  }
}
