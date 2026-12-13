import { jest } from '@jest/globals';
import crypto from 'crypto';
import { pool, query } from '../src/db/index.js';
import {
  enqueueDocumentProcessing,
  claimNextJob,
  completeJob,
  failJob,
  getQueueStats,
  isRetryableError,
  backoffSeconds,
} from '../src/jobs/jobQueue.js';
import { runOnce } from '../src/jobs/worker.js';
import { encryptJson, decryptJson } from '../src/utils/secretBox.js';

describe('背景工作佇列（PostgreSQL SKIP LOCKED）', () => {
  let userId;
  let documentId;

  beforeAll(async () => {
    const email = `queue_${crypto.randomUUID()}@test.local`;
    const u = await query(
      `INSERT INTO users (email, password_hash, display_name) VALUES ($1, 'x', 'Queue') RETURNING id;`,
      [email]
    );
    userId = u.rows[0].id;
  });

  beforeEach(async () => {
    await query('DELETE FROM processing_jobs;');
    const d = await query(
      `INSERT INTO documents (user_id, original_filename, storage_path, file_size, mime_type, file_extension, checksum_sha256)
       VALUES ($1, 'a.txt', 'users/x/a.txt', 1, 'text/plain', '.txt', 'h') RETURNING id;`,
      [userId]
    );
    documentId = d.rows[0].id;
  });

  afterAll(async () => {
    await query('DELETE FROM users WHERE id = $1;', [userId]);
  });

  test('加密工作參數，資料庫看不到明文 API Key', async () => {
    const job = await enqueueDocumentProcessing({ documentId, userId, apiKey: 'gsk_secret_123' });
    const raw = await query('SELECT payload_encrypted FROM processing_jobs WHERE id = $1;', [job.id]);
    expect(raw.rows[0].payload_encrypted).not.toContain('gsk_secret_123');
    expect(decryptJson(raw.rows[0].payload_encrypted)).toEqual({ apiKey: 'gsk_secret_123', baseUrl: null });
    expect(() => decryptJson(encryptJson({ a: 1 }, 'k1'), 'k2')).toThrow();
  });

  test('同一份文件重新排隊時取代尚未執行的舊工作', async () => {
    await enqueueDocumentProcessing({ documentId, userId });
    await enqueueDocumentProcessing({ documentId, userId });
    const stats = await getQueueStats();
    expect(stats.queued).toBe(1);
  });

  test('兩個 worker 同時搶工作，不會拿到同一筆', async () => {
    await enqueueDocumentProcessing({ documentId, userId, apiKey: 'k' });
    const [a, b] = await Promise.all([claimNextJob('w1'), claimNextJob('w2')]);
    const claimed = [a, b].filter(Boolean);
    expect(claimed).toHaveLength(1);
    expect(claimed[0].payload.apiKey).toBe('k');
    expect(claimed[0].attempts).toBe(1);
  });

  test('完成後清除加密參數', async () => {
    await enqueueDocumentProcessing({ documentId, userId, apiKey: 'k' });
    const job = await claimNextJob('w1');
    await completeJob(job.id);
    const row = await query('SELECT status, payload_encrypted FROM processing_jobs WHERE id = $1;', [job.id]);
    expect(row.rows[0]).toEqual({ status: 'done', payload_encrypted: null });
  });

  test('可重試錯誤會延後重跑，次數用完才標為失敗', async () => {
    await enqueueDocumentProcessing({ documentId, userId });
    let job = await claimNextJob('w1');
    expect(await failJob(job, new Error('Groq 429 rate limit'))).toBe('retry');
    let row = await query('SELECT status, run_after > NOW() AS delayed FROM processing_jobs WHERE id = $1;', [job.id]);
    expect(row.rows[0]).toEqual({ status: 'queued', delayed: true });
    const doc = await query('SELECT status, error_message FROM documents WHERE id = $1;', [documentId]);
    expect(doc.rows[0].status).toBe('pending');
    expect(doc.rows[0].error_message).toContain('自動重試');

    // 延後中的工作不能被領取
    expect(await claimNextJob('w1')).toBeNull();

    await query(`UPDATE processing_jobs SET run_after = NOW(), attempts = max_attempts - 1 WHERE id = $1;`, [job.id]);
    job = await claimNextJob('w1');
    expect(await failJob(job, new Error('still failing'))).toBe('failed');
    row = await query('SELECT status FROM processing_jobs WHERE id = $1;', [job.id]);
    expect(row.rows[0].status).toBe('failed');
  });

  test('檔案遺失等錯誤不重試', async () => {
    expect(isRetryableError(new Error('FILE_NOT_FOUND: x'))).toBe(false);
    expect(isRetryableError(new Error('timeout'))).toBe(true);
    expect(backoffSeconds(1)).toBe(30);
    expect(backoffSeconds(3)).toBe(120);
    expect(backoffSeconds(99)).toBe(1800);
  });

  test('worker 當機留下的 running 工作逾時後可被其他 worker 接手', async () => {
    await enqueueDocumentProcessing({ documentId, userId });
    const job = await claimNextJob('crashed');
    await query(`UPDATE processing_jobs SET locked_at = NOW() - INTERVAL '2 hours' WHERE id = $1;`, [job.id]);
    const again = await claimNextJob('w2', { staleAfterMs: 60 * 1000 });
    expect(again.id).toBe(job.id);
    expect(again.attempts).toBe(2);
  });

  test('runOnce 呼叫對應的處理函式並回報結果', async () => {
    await enqueueDocumentProcessing({ documentId, userId, apiKey: 'abc' });
    const handler = jest.fn().mockResolvedValue({});
    expect(await runOnce('w1', { handlers: { process_document: handler } })).toBe(true);
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ documentId, payload: { apiKey: 'abc', baseUrl: null } }));
    expect((await getQueueStats()).done).toBe(1);
    expect(await runOnce('w1', { handlers: { process_document: handler } })).toBe(false);
  });

  test('實際跑完整解析流程（文字檔）', async () => {
    const { storageAdapter } = await import('../src/storage/index.js');
    const content = Buffer.from('雲端運算期末報告：物件儲存與背景佇列。');
    const saved = await storageAdapter.saveFile(`users/${userId}/${documentId}/a.txt`, content);
    await query(`UPDATE documents SET storage_path = $2, checksum_sha256 = $3, file_size = $4 WHERE id = $1;`, [
      documentId, saved.storagePath, saved.checksum, saved.size,
    ]);
    await enqueueDocumentProcessing({ documentId, userId });
    expect(await runOnce('w1')).toBe(true);
    const doc = await query('SELECT status FROM documents WHERE id = $1;', [documentId]);
    expect(doc.rows[0].status).toBe('completed');
    const chunks = await query('SELECT COUNT(*)::int AS n FROM document_chunks WHERE document_id = $1;', [documentId]);
    expect(chunks.rows[0].n).toBeGreaterThan(0);
    await storageAdapter.deleteFile(saved.storagePath);
  });
});
