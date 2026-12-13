import { createApp } from './app.js';
import { config, assertProductionSecrets } from './config/index.js';
import { pool } from './db/index.js';
import { runMigration } from './db/migrate.js';
import { startWorker } from './jobs/worker.js';

assertProductionSecrets();

const app = createApp();

const PORT = Number(process.env.PORT) || config.port || 3000;
const HOST = '0.0.0.0';
const MIGRATION_TIMEOUT_MS = 15000;

async function runStartupMigration() {
  if (config.env === 'test') return;
  console.log('[Startup] Running DB migration...');
  let timerId;
  try {
    await Promise.race([
      runMigration(),
      new Promise((_, reject) => {
        timerId = setTimeout(() => {
          reject(new Error(`Migration timed out after ${MIGRATION_TIMEOUT_MS}ms`));
        }, MIGRATION_TIMEOUT_MS);
      }),
    ]);
    console.log('[Startup] Migration completed');
  } catch (err) {
    console.error('[Startup Migration Warning] Failed to run automatic migration:', err.message);
  } finally {
    if (timerId) clearTimeout(timerId);
  }
}

// 立即綁定 0.0.0.0 與 PORT，確保 Render 部署在 1 秒內偵測到開放連接埠
const server = app.listen(PORT, HOST, () => {
  console.log(`[Server] Listening on 0.0.0.0:${PORT} (env: ${config.env})`);
  // 於伺服器監聽啟動後非阻塞執行資料庫遷移，完成後啟動內建背景 Worker
  runStartupMigration().then(() => {
    if (config.env !== 'test' && config.jobs.runInProcess) {
      inProcessWorker = startWorker({ workerId: `web-${process.pid}` });
    }
  });
});

let inProcessWorker = null;

// 優雅關機處理 (Graceful Shutdown)
function handleShutdown(signal) {
  console.log(`\n[Server] Received ${signal}. Starting graceful shutdown...`);
  server.close(async () => {
    console.log('[Server] HTTP server closed.');
    try {
      if (inProcessWorker) await inProcessWorker.stop();
      await pool.end();
      console.log('[Database] Database pool drained.');
      process.exit(0);
    } catch (err) {
      console.error('[Database Error] Error draining pool:', err);
      process.exit(1);
    }
  });

  // 超過 10 秒強制終止
  setTimeout(() => {
    console.error('[Server] Could not close connections in time, forcefully shutting down');
    process.exit(1);
  }, 10000);
}

process.on('SIGTERM', () => handleShutdown('SIGTERM'));
process.on('SIGINT', () => handleShutdown('SIGINT'));
