/**
 * 獨立的背景 Worker 行程（Render Background Worker 用）：
 *   npm run worker
 * 部署成獨立服務後，請在 Web 服務設定 RUN_WORKER_IN_PROCESS=false，
 * 讓 OCR 與影片轉錄完全不佔用 Web 伺服器的 CPU 與記憶體。
 */
import { assertProductionSecrets } from './config/index.js';
import { pool } from './db/index.js';
import { runMigration } from './db/migrate.js';
import { startWorker } from './jobs/worker.js';

assertProductionSecrets();

await runMigration().catch((err) => {
  console.error('[Worker] Migration failed, continuing:', err.message);
});

const worker = startWorker();

async function shutdown(signal) {
  console.log(`[Worker] Received ${signal}, finishing current job...`);
  const force = setTimeout(() => process.exit(1), 25000);
  await worker.stop();
  await pool.end().catch(() => {});
  clearTimeout(force);
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
