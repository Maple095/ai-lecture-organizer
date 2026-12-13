import { jest } from '@jest/globals';
import crypto from 'crypto';
import request from 'supertest';
import { query } from '../src/db/index.js';
import { config } from '../src/config/index.js';
import { createApp } from '../src/app.js';
import { tokenizeChinese2Gram } from '../src/services/searchService.js';
import {
  embedTexts,
  embedDocumentChunks,
  semanticSearchChunks,
  hybridSearchChunks,
  reciprocalRankFusion,
  resolveEmbeddingsUrl,
  toVectorLiteral,
  getEmbeddingStatus,
  resetVectorAvailabilityCache,
} from '../src/services/embeddingService.js';

const DIMS = config.embedding.dimensions;

/** 假的嵌入：依關鍵概念決定向量方向，讓「意思相近」的文字向量相近 */
const CONCEPTS = [
  ['虛擬', 'VM', 'hypervisor', '虛擬機'],
  ['容器', 'Docker', 'container'],
  ['物件儲存', 'S3', 'bucket'],
];
function fakeVector(text) {
  const v = new Array(DIMS).fill(0);
  CONCEPTS.forEach((words, i) => {
    if (words.some((w) => text.includes(w))) v[i] = 1;
  });
  v[DIMS - 1] = 0.01; // 避免零向量
  return v;
}
const fakeEmbed = async (texts) => texts.map(fakeVector);

describe('語意搜尋（pgvector）', () => {
  let userId;
  let documentId;
  const user = () => ({ id: userId, email: 'sem@test.local', displayName: 'Sem' });

  beforeAll(async () => {
    resetVectorAvailabilityCache();
    const u = await query(
      `INSERT INTO users (email, password_hash, display_name) VALUES ($1, 'x', 'Sem') RETURNING id;`,
      [`sem_${crypto.randomUUID()}@test.local`]
    );
    userId = u.rows[0].id;
    const d = await query(
      `INSERT INTO documents (user_id, original_filename, storage_path, file_size, mime_type, file_extension, checksum_sha256, status)
       VALUES ($1, '雲端講義.txt', 'x', 1, 'text/plain', '.txt', 'h', 'completed') RETURNING id;`,
      [userId]
    );
    documentId = d.rows[0].id;
    const contents = [
      'Hypervisor 讓一台實體主機同時執行多個 VM。',
      'Docker container 共用主機核心，啟動比較快。',
      'S3 bucket 適合存放大型講義與影片檔案。',
    ];
    for (let i = 0; i < contents.length; i += 1) {
      await query(
        `INSERT INTO document_chunks (document_id, user_id, chunk_index, content, source_location, search_vector)
         VALUES ($1, $2, $3, $4, '{}'::jsonb, to_tsvector('simple', $5));`,
        [documentId, userId, i, contents[i], tokenizeChinese2Gram(contents[i]).join(' ')]
      );
    }
  });

  afterAll(async () => {
    await query('DELETE FROM users WHERE id = $1;', [userId]);
  });

  test('Embeddings 網址沿用各家服務的路徑規則', () => {
    expect(resolveEmbeddingsUrl('https://api.openai.com')).toBe('https://api.openai.com/v1/embeddings');
    expect(resolveEmbeddingsUrl('https://generativelanguage.googleapis.com')).toBe(
      'https://generativelanguage.googleapis.com/v1beta/openai/embeddings'
    );
    expect(toVectorLiteral([0.5, NaN, 1])).toBe('[0.5,0,1]');
  });

  test('embedTexts 呼叫 OpenAI 相容 API 並依 index 排序', async () => {
    const cfg = { apiKey: 'sk-test', baseUrl: 'https://api.openai.com/v1', model: 'm', dimensions: 2 };
    const fetchImpl = jest.fn(async (url, init) => {
      expect(url).toBe('https://api.openai.com/v1/embeddings');
      expect(init.headers.Authorization).toBe('Bearer sk-test');
      expect(JSON.parse(init.body)).toEqual({ model: 'm', input: ['a', 'b'], dimensions: 2 });
      return { ok: true, json: async () => ({ data: [{ index: 1, embedding: [0, 1] }, { index: 0, embedding: [1, 0] }] }) };
    });
    expect(await embedTexts(['a', 'b'], { cfg, fetchImpl })).toEqual([[1, 0], [0, 1]]);
  });

  test('未設定金鑰或維度不符時拋錯', async () => {
    await expect(embedTexts(['a'], { cfg: { apiKey: '', baseUrl: 'x', model: 'm', dimensions: 2 } })).rejects.toThrow(
      'EMBEDDING_NOT_CONFIGURED'
    );
    const cfg = { apiKey: 'k', baseUrl: 'https://api.openai.com/v1', model: 'm', dimensions: 3 };
    const fetchImpl = async () => ({ ok: true, json: async () => ({ data: [{ index: 0, embedding: [1, 0] }] }) });
    await expect(embedTexts(['a'], { cfg, fetchImpl })).rejects.toThrow('格式不符');
  });

  test('RRF：兩種搜尋都排前面的結果分數最高', () => {
    const merged = reciprocalRankFusion([
      { source: 'keyword', items: [{ id: 'a' }, { id: 'b' }] },
      { source: 'semantic', items: [{ id: 'b', similarity: 0.9 }, { id: 'c', similarity: 0.5 }] },
    ]);
    expect(merged.map((m) => m.id)).toEqual(['b', 'a', 'c']);
    expect(merged[0].matched_by).toEqual(['keyword', 'semantic']);
  });

  test('建立向量後，用不同字眼也能找到意思相近的段落', async () => {
    const { embedded } = await embedDocumentChunks(documentId, { embed: fakeEmbed, cfg: { ...config.embedding, batchSize: 2 } });
    expect(embedded).toBe(3);
    // 再跑一次不會重複建立
    expect((await embedDocumentChunks(documentId, { embed: fakeEmbed })).embedded).toBe(0);

    // 「虛擬機」這個詞沒有出現在講義原文，全文檢索找不到，語意搜尋可以
    const results = await semanticSearchChunks({ userId, queryStr: '什麼是虛擬機', limit: 3 }, { embed: fakeEmbed });
    expect(results[0].content).toContain('Hypervisor');
    expect(results[0].similarity).toBeGreaterThan(0.9);
  });

  test('其他使用者搜尋不到這些向量（多租戶隔離）', async () => {
    const other = crypto.randomUUID();
    const results = await semanticSearchChunks({ userId: other, queryStr: 'VM' }, { embed: fakeEmbed });
    expect(results).toEqual([]);
  });

  test('混合搜尋合併兩邊結果；語意搜尋失敗時退回全文檢索', async () => {
    const hybrid = await hybridSearchChunks(
      { userId, queryStr: '容器', limit: 5 },
      { semanticEnabled: true, embed: fakeEmbed }
    );
    expect(hybrid.strategy).toBe('hybrid');
    expect(hybrid.items[0].content).toContain('Docker');

    const fallback = await hybridSearchChunks(
      { userId, queryStr: '容器', limit: 5 },
      { semanticEnabled: true, embed: async () => { throw new Error('API down'); } }
    );
    expect(fallback.strategy).toBe('keyword');
  });

  test('API：strategy=semantic 未啟用時回 400；狀態端點回報進度', async () => {
    const original = config.embedding.apiKey;
    config.embedding.apiKey = '';
    try {
      const app = createApp({ testUser: user() });
      const res = await request(app).get('/api/search').query({ q: 'VM', strategy: 'semantic' });
      expect(res.status).toBe(400);
      expect(res.body.error.code || res.body.code).toBeDefined();

      const hybrid = await request(app).get('/api/search').query({ q: 'Docker', strategy: 'hybrid' });
      expect(hybrid.status).toBe(200);
      expect(hybrid.body.data.strategy).toBe('keyword');

      const status = await getEmbeddingStatus(userId);
      expect(status).toEqual(expect.objectContaining({ enabled: false, pgvectorAvailable: true, totalChunks: 3, embeddedChunks: 3 }));
    } finally {
      config.embedding.apiKey = original;
    }
  });
});
