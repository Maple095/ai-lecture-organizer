import os from 'os';
import { config } from '../config/index.js';
import { processDocument } from '../services/pipelineService.js';
import { embedDocumentChunks, isSemanticSearchEnabled } from '../services/embeddingService.js';
import { claimNextJob, completeJob, failJob, enqueueDocumentEmbedding } from './jobQueue.js';

export const handlers = {
  process_document: async (job) => {
    const result = await processDocument(job.documentId, {
      apiKey: job.payload?.apiKey || null,
      baseUrl: job.payload?.baseUrl || null,
    });
    // 解析完成後接著建立語意搜尋向量（有設定 Embeddings API 與 pgvector 時）
    if (await isSemanticSearchEnabled()) {
      await enqueueDocumentEmbedding({ documentId: job.documentId, userId: job.userId });
    }
    return result;
  },
  embed_document: (job) => embedDocumentChunks(job.documentId),
};

/**
 * 執行一個工作（若有）。回傳 true 表示有處理到工作。
 */
export async function runOnce(workerId, deps = {}) {
  const claim = deps.claimNextJob || claimNextJob;
  const complete = deps.completeJob || completeJob;
  const fail = deps.failJob || failJob;
  const handlerMap = deps.handlers || handlers;

  const job = await claim(workerId);
  if (!job) return false;

  const handler = handlerMap[job.type];
  try {
    if (!handler) throw new Error(`UNSUPPORTED: Unknown job type ${job.type}`);
    await handler(job);
    await complete(job.id);
    console.log(`[Worker ${workerId}] Job ${job.id} (${job.type}) done`);
  } catch (err) {
    const outcome = await fail(job, err);
    console.warn(`[Worker ${workerId}] Job ${job.id} ${outcome}: ${err.message}`);
  }
  return true;
}

/**
 * 啟動輪詢迴圈。有工作就連續處理，沒有工作就等 pollIntervalMs 再查。
 * @returns {{ stop: () => Promise<void>, workerId: string }}
 */
export function startWorker({
  workerId = `${os.hostname()}-${process.pid}`,
  pollIntervalMs = config.jobs.pollIntervalMs,
  deps = {},
} = {}) {
  let stopped = false;
  let timer = null;
  let current = Promise.resolve();

  const tick = async () => {
    if (stopped) return;
    let worked = false;
    try {
      worked = await runOnce(workerId, deps);
    } catch (err) {
      console.error(`[Worker ${workerId}] Poll error:`, err.message);
    }
    if (!stopped) {
      timer = setTimeout(() => {
        current = tick();
      }, worked ? 0 : pollIntervalMs);
    }
  };

  console.log(`[Worker ${workerId}] Started (poll every ${pollIntervalMs}ms)`);
  current = tick();

  return {
    workerId,
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      await current.catch(() => {});
      console.log(`[Worker ${workerId}] Stopped`);
    },
  };
}
