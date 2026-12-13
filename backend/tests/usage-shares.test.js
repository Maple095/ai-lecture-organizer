import crypto from 'crypto';
import request from 'supertest';
import { query } from '../src/db/index.js';
import { config } from '../src/config/index.js';
import { createApp } from '../src/app.js';
import { storageAdapter } from '../src/storage/index.js';
import { startOfTodayTaipei, assertStorageQuota } from '../src/services/usageService.js';
import { hasUserApiKey } from '../src/middlewares/aiQuota.js';
import { hashToken } from '../src/services/shareService.js';

async function createUser(label) {
  const res = await query(
    `INSERT INTO users (email, password_hash, display_name) VALUES ($1, 'x', $2) RETURNING id;`,
    [`${label}_${crypto.randomUUID()}@test.local`, label]
  );
  return res.rows[0].id;
}

describe('使用量儀表板與配額', () => {
  let userId;
  let app;
  const originalQuota = config.quotas.aiDailyServerKey;
  const originalStorage = config.quotas.storageMb;

  beforeAll(async () => {
    userId = await createUser('usage');
    app = createApp({ testUser: { id: userId, email: 'u@test.local', displayName: 'Usage' } });
  });

  afterAll(async () => {
    config.quotas.aiDailyServerKey = originalQuota;
    config.quotas.storageMb = originalStorage;
    await query('DELETE FROM users WHERE id = $1;', [userId]);
  });

  test('台灣時間每日 00:00 重置', () => {
    // 台灣 12/13 07:30 → 當天起點是 12/12 16:00 UTC
    expect(startOfTodayTaipei(new Date('2026-12-12T23:30:00Z')).toISOString()).toBe('2026-12-12T16:00:00.000Z');
    expect(startOfTodayTaipei(new Date('2026-12-12T15:59:00Z')).toISOString()).toBe('2026-12-11T16:00:00.000Z');
  });

  test('判斷是否自帶金鑰', () => {
    expect(hasUserApiKey({ body: { apiKey: 'k' } })).toBe(true);
    expect(hasUserApiKey({ body: { aiConfig: { apiKey: 'k' } } })).toBe(true);
    expect(hasUserApiKey({ body: { apiKey: '  ' } })).toBe(false);
    expect(hasUserApiKey({ body: {} })).toBe(false);
  });

  test('伺服器金鑰用完每日配額回 429；自帶金鑰不受限', async () => {
    config.quotas.aiDailyServerKey = 2;
    for (let i = 0; i < 2; i += 1) {
      await query(`INSERT INTO ai_usage_events (user_id, feature, used_server_key, status_code) VALUES ($1, 'chat', true, 200);`, [userId]);
    }
    // 失敗的呼叫不計入配額
    await query(`INSERT INTO ai_usage_events (user_id, feature, used_server_key, status_code) VALUES ($1, 'chat', true, 502);`, [userId]);

    const blocked = await request(app).post('/api/chat/quiz').send({});
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('AI_QUOTA_EXCEEDED');

    // 自帶金鑰：通過配額檢查（之後可能因為沒有講義而失敗，但不會是 429）
    const own = await request(app).post('/api/chat/quiz').send({ apiKey: 'sk-own-key' });
    expect(own.status).not.toBe(429);
    await new Promise((r) => setTimeout(r, 50));
    const rows = await query(`SELECT used_server_key FROM ai_usage_events WHERE user_id = $1 AND used_server_key = false;`, [userId]);
    expect(rows.rowCount).toBe(1);
  });

  test('儀表板回傳儲存空間與 AI 使用量', async () => {
    await query(
      `INSERT INTO documents (user_id, original_filename, storage_path, file_size, mime_type, file_extension, checksum_sha256)
       VALUES ($1, 'a.pdf', 'x', 3145728, 'application/pdf', '.pdf', 'h');`,
      [userId]
    );
    const res = await request(app).get('/api/usage');
    expect(res.status).toBe(200);
    const { storage, ai } = res.body.data;
    expect(storage.usedBytes).toBe(3145728);
    expect(storage.byType[0]).toEqual({ ext: '.pdf', count: 1, bytes: 3145728 });
    expect(ai.todayServerKeyCalls).toBe(2);
    expect(ai.dailyServerKeyQuota).toBe(2);
    expect(ai.remainingToday).toBe(0);
    expect(ai.byFeature[0].feature).toBe('chat');
  });

  test('儲存空間超過上限拒絕上傳', async () => {
    config.quotas.storageMb = 4;
    await expect(assertStorageQuota(userId, 2 * 1024 * 1024)).rejects.toMatchObject({ code: 'STORAGE_QUOTA_EXCEEDED', status: 413 });
    await expect(assertStorageQuota(userId, 100)).resolves.toBeUndefined();
    const res = await request(app)
      .post('/api/documents/upload')
      .attach('file', Buffer.alloc(2 * 1024 * 1024, 'a'), 'big.txt');
    expect(res.status).toBe(413);
    config.quotas.storageMb = 0;
    await expect(assertStorageQuota(userId, 10 ** 12)).resolves.toBeUndefined();
  });
});

describe('課程唯讀分享連結', () => {
  let ownerId;
  let courseId;
  let docId;
  let ownerApp;
  const publicApp = createApp();
  const storagePath = () => `users/${ownerId}/${docId}/notes.txt`;

  beforeAll(async () => {
    ownerId = await createUser('owner');
    ownerApp = createApp({ testUser: { id: ownerId, email: 'o@test.local', displayName: '王同學' } });
    const c = await query(`INSERT INTO courses (user_id, name, code) VALUES ($1, '雲端運算', 'CS401') RETURNING id;`, [ownerId]);
    courseId = c.rows[0].id;
    const d = await query(
      `INSERT INTO documents (user_id, course_id, original_filename, storage_path, file_size, mime_type, file_extension, checksum_sha256, status)
       VALUES ($1, $2, '第一週.txt', 'tmp', 12, 'text/plain', '.txt', 'h', 'completed') RETURNING id;`,
      [ownerId, courseId]
    );
    docId = d.rows[0].id;
    await query(`UPDATE documents SET storage_path = $2 WHERE id = $1;`, [docId, storagePath()]);
    await storageAdapter.saveFile(storagePath(), Buffer.from('hello cloud!'));
    await query(
      `INSERT INTO document_chunks (document_id, user_id, chunk_index, content, source_location, page_number, search_vector)
       VALUES ($1, $2, 0, 'IaaS 提供虛擬機器', '{}'::jsonb, 1, to_tsvector('simple', 'IaaS'));`,
      [docId, ownerId]
    );
    // 筆記本底圖不應出現在分享裡
    await query(
      `INSERT INTO documents (user_id, course_id, original_filename, storage_path, file_size, mime_type, file_extension, checksum_sha256, is_notebook_asset)
       VALUES ($1, $2, 'bg.png', 'x', 1, 'image/png', '.png', 'h', true);`,
      [ownerId, courseId]
    );
  });

  afterAll(async () => {
    await storageAdapter.deleteFile(storagePath());
    await query('DELETE FROM users WHERE id = $1;', [ownerId]);
  });

  let token;
  let shareId;

  test('擁有者建立連結；資料庫只存雜湊', async () => {
    const res = await request(ownerApp).post(`/api/courses/${courseId}/shares`).send({ expiresInDays: 7 });
    expect(res.status).toBe(201);
    token = res.body.data.token;
    shareId = res.body.data.id;
    expect(res.body.data.path).toBe(`/share/${token}`);
    expect(token.length).toBeGreaterThanOrEqual(43);
    const row = await query(`SELECT token_hash FROM course_shares WHERE id = $1;`, [shareId]);
    expect(row.rows[0].token_hash).toBe(hashToken(token));
    expect(JSON.stringify(row.rows[0])).not.toContain(token);
  });

  test('不需登入即可查看課程與講義，筆記本底圖不會外流', async () => {
    const res = await request(publicApp).get(`/api/public/shares/${token}`);
    expect(res.status).toBe(200);
    expect(res.headers['x-robots-tag']).toContain('noindex');
    expect(res.body.data.course.name).toBe('雲端運算');
    expect(res.body.data.ownerName).toBe('owner');
    expect(res.body.data.documents.map((d) => d.original_filename)).toEqual(['第一週.txt']);
    expect(res.body.data.documents[0].storage_path).toBeUndefined();

    const chunks = await request(publicApp).get(`/api/public/shares/${token}/documents/${docId}/chunks`);
    expect(chunks.body.data.chunks[0].content).toBe('IaaS 提供虛擬機器');

    const file = await request(publicApp).get(`/api/public/shares/${token}/documents/${docId}/file?disposition=inline`);
    expect(file.status).toBe(200);
    expect(file.text).toBe('hello cloud!');
    // 純文字不在可直接開啟的白名單，強制下載
    expect(file.headers['content-disposition']).toMatch(/^attachment/);
  });

  test('不能用分享連結讀取課程以外的講義', async () => {
    const otherUser = await createUser('other');
    const d = await query(
      `INSERT INTO documents (user_id, original_filename, storage_path, file_size, mime_type, file_extension, checksum_sha256)
       VALUES ($1, 'secret.txt', 'x', 1, 'text/plain', '.txt', 'h') RETURNING id;`,
      [otherUser]
    );
    const res = await request(publicApp).get(`/api/public/shares/${token}/documents/${d.rows[0].id}/chunks`);
    expect(res.status).toBe(404);
    await query('DELETE FROM users WHERE id = $1;', [otherUser]);
  });

  test('列出連結（不含 token）並統計瀏覽次數；別人不能管理', async () => {
    const list = await request(ownerApp).get(`/api/courses/${courseId}/shares`);
    expect(list.body.data.items[0]).toEqual(expect.objectContaining({ id: shareId, active: true, viewCount: 1 }));
    expect(list.body.data.items[0].token).toBeUndefined();

    const stranger = createApp({ testUser: { id: crypto.randomUUID(), email: 's@test.local', displayName: 'S' } });
    expect((await request(stranger).post(`/api/courses/${courseId}/shares`).send({})).status).toBe(404);
    expect((await request(stranger).delete(`/api/courses/${courseId}/shares/${shareId}`)).status).toBe(404);
  });

  test('關閉下載時拒絕取得原檔', async () => {
    const res = await request(ownerApp).post(`/api/courses/${courseId}/shares`).send({ allowDownload: false });
    const file = await request(publicApp).get(`/api/public/shares/${res.body.data.token}/documents/${docId}/file`);
    expect(file.status).toBe(403);
  });

  test('撤銷、過期或亂猜的 token 一律 404', async () => {
    expect((await request(ownerApp).delete(`/api/courses/${courseId}/shares/${shareId}`)).status).toBe(200);
    expect((await request(publicApp).get(`/api/public/shares/${token}`)).status).toBe(404);

    const expiring = await request(ownerApp).post(`/api/courses/${courseId}/shares`).send({ expiresInDays: 1 });
    await query(`UPDATE course_shares SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1;`, [expiring.body.data.id]);
    expect((await request(publicApp).get(`/api/public/shares/${expiring.body.data.token}`)).status).toBe(404);

    expect((await request(publicApp).get(`/api/public/shares/${'a'.repeat(43)}`)).status).toBe(404);
    expect((await request(publicApp).get('/api/public/shares/short')).status).toBe(404);
    expect((await request(ownerApp).post(`/api/courses/${courseId}/shares`).send({ expiresInDays: 999 })).status).toBe(400);
  });
});
