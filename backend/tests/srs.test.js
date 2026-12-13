import crypto from 'crypto';
import request from 'supertest';
import { query } from '../src/db/index.js';
import { createApp } from '../src/app.js';
import { sm2, addCards, listDueCards, reviewCard, getReviewStats } from '../src/services/srsService.js';

const DAY = 24 * 60 * 60 * 1000;

describe('SM-2 演算法', () => {
  const fresh = { easeFactor: 2.5, intervalDays: 0, repetitions: 0, lapses: 0 };
  const now = new Date('2026-12-13T00:00:00Z');

  test('答對時間隔 1 天 → 6 天 → × EF', () => {
    const r1 = sm2(fresh, 4, now);
    expect(r1.intervalDays).toBe(1);
    expect(r1.repetitions).toBe(1);
    expect(r1.dueAt.getTime() - now.getTime()).toBe(DAY);
    const r2 = sm2(r1, 4, now);
    expect(r2.intervalDays).toBe(6);
    const r3 = sm2(r2, 4, now);
    expect(r3.intervalDays).toBe(Math.round(6 * r2.easeFactor));
  });

  test('EF 依分數調整：5 分增加、3 分減少、4 分不變', () => {
    expect(sm2(fresh, 5).easeFactor).toBe(2.6);
    expect(sm2(fresh, 4).easeFactor).toBe(2.5);
    expect(sm2(fresh, 3).easeFactor).toBe(2.36);
  });

  test('忘記時重新開始、記一次遺忘，EF 不低於 1.3', () => {
    const learned = { easeFactor: 1.4, intervalDays: 30, repetitions: 5, lapses: 0 };
    const r = sm2(learned, 0);
    expect(r).toEqual(expect.objectContaining({ intervalDays: 1, repetitions: 0, lapses: 1, easeFactor: 1.3 }));
  });
});

describe('間隔複習 API', () => {
  let userId;
  let app;

  beforeAll(async () => {
    const u = await query(
      `INSERT INTO users (email, password_hash, display_name) VALUES ($1, 'x', 'SRS') RETURNING id;`,
      [`srs_${crypto.randomUUID()}@test.local`]
    );
    userId = u.rows[0].id;
    app = createApp({ testUser: { id: userId, email: 'srs@test.local', displayName: 'SRS' } });
  });

  afterAll(async () => {
    await query('DELETE FROM users WHERE id = $1;', [userId]);
  });

  test('加入卡片並去除重複', async () => {
    const res = await request(app).post('/api/reviews/cards').send({
      cards: [
        { front: '什麼是 IaaS？', back: '基礎設施即服務', sourceDoc: '雲端講義.pdf', pageNumber: 3 },
        { front: '什麼是 PaaS？', back: '平台即服務' },
        { front: '  什麼是 iaas？ ', back: '重複' },
        { front: '' },
      ],
    });
    expect(res.status).toBe(201);
    expect(res.body.data.added).toBe(2);
    expect(res.body.data.skipped).toBe(2);
  });

  test('新卡片立刻到期；複習後排到明天', async () => {
    const due = await request(app).get('/api/reviews/due');
    expect(due.body.data.items).toHaveLength(2);
    const card = due.body.data.items[0];

    const reviewed = await request(app).post(`/api/reviews/cards/${card.id}/review`).send({ grade: 4 });
    expect(reviewed.status).toBe(200);
    expect(reviewed.body.data.intervalDays).toBe(1);
    expect(new Date(reviewed.body.data.dueAt).getTime()).toBeGreaterThan(Date.now() + DAY - 60000);

    const dueAfter = await request(app).get('/api/reviews/due');
    expect(dueAfter.body.data.items).toHaveLength(1);
  });

  test('明天再查就會到期；統計包含記得率', async () => {
    const tomorrow = new Date(Date.now() + DAY + 1000);
    expect(await listDueCards({ userId, now: tomorrow })).toHaveLength(2);
    const stats = await getReviewStats({ userId });
    expect(stats).toEqual(expect.objectContaining({ total: 2, due: 1, retentionRate: 100 }));
    expect(stats.last30Days[0].reviews).toBe(1);
  });

  test('輸入檢查與權限隔離', async () => {
    const { cards } = await addCards({ userId, cards: [{ front: '隔離測試' }] });
    const bad = await request(app).post(`/api/reviews/cards/${cards[0].id}/review`).send({ grade: 9 });
    expect(bad.status).toBe(400);
    expect((await request(app).post('/api/reviews/cards/not-a-uuid/review').send({ grade: 3 })).status).toBe(404);

    const otherApp = createApp({ testUser: { id: crypto.randomUUID(), email: 'o@test.local', displayName: 'O' } });
    expect((await request(otherApp).post(`/api/reviews/cards/${cards[0].id}/review`).send({ grade: 3 })).status).toBe(404);
    expect((await request(otherApp).delete(`/api/reviews/cards/${cards[0].id}`)).status).toBe(404);

    expect((await request(app).delete(`/api/reviews/cards/${cards[0].id}`)).status).toBe(200);
    await expect(reviewCard({ userId, cardId: cards[0].id, grade: 3 })).rejects.toThrow('找不到');
  });
});
