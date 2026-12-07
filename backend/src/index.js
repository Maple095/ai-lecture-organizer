import { createApp } from './app.js';
import { config } from './config/index.js';
import { pool } from './db/index.js';
import { runMigration } from './db/migrate.js';

const app = createApp();

const PORT = process.env.PORT || config.port || 3000;
const HOST = '0.0.0.0';

// 啟動時自動執行冪等資料庫遷移 (Idempotent Migration)
if (config.env !== 'test') {
  try {
    await runMigration();
  } catch (err) {
    console.error('[Startup Migration Warning] Failed to run automatic migration:', err.message);
  }
}

const server = app.listen(PORT, HOST, () => {
  console.log(`[Server] AI Cloud Lecture Platform backend listening on http://${HOST}:${PORT} (env: ${config.env})`);
});

// 優雅關機處理 (Graceful Shutdown)
function handleShutdown(signal) {
  console.log(`\n[Server] Received ${signal}. Starting graceful shutdown...`);
  server.close(async () => {
    console.log('[Server] HTTP server closed.');
    try {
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
