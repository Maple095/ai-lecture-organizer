import crypto from 'crypto';
import { query as defaultQuery } from '../db/index.js';

/**
 * SM-2 間隔複習（SuperMemo 2 演算法）
 *
 * 每張卡片記錄「難易度係數 EF」「間隔天數」「連續答對次數」。
 * 複習時使用者自評 0~5 分：
 *   - 3 分以上算記得：間隔依序為 1 天 → 6 天 → 上次間隔 × EF
 *   - 3 分以下算忘記：重新從 1 天開始，並記一次遺忘（lapse）
 * EF 依分數調整（越難越小，最低 1.3），讓難的卡片更常出現、簡單的卡片間隔拉長。
 */

const MIN_EASE = 1.3;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 純函式：計算複習後的新排程
 * @param {{ easeFactor: number, intervalDays: number, repetitions: number, lapses?: number }} card
 * @param {number} grade 0~5
 * @param {Date} [now]
 */
export function sm2(card, grade, now = new Date()) {
  const q = Math.max(0, Math.min(5, Math.round(Number(grade))));
  let { easeFactor = 2.5, intervalDays = 0, repetitions = 0, lapses = 0 } = card;

  if (q >= 3) {
    if (repetitions === 0) intervalDays = 1;
    else if (repetitions === 1) intervalDays = 6;
    else intervalDays = Math.max(1, Math.round(intervalDays * easeFactor));
    repetitions += 1;
  } else {
    repetitions = 0;
    intervalDays = 1;
    lapses += 1;
  }

  easeFactor = easeFactor + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02));
  easeFactor = Math.max(MIN_EASE, Math.round(easeFactor * 100) / 100);

  return {
    easeFactor,
    intervalDays,
    repetitions,
    lapses,
    dueAt: new Date(now.getTime() + intervalDays * DAY_MS),
  };
}

function hashFront(front) {
  return crypto.createHash('sha256').update(String(front).trim().toLowerCase()).digest('hex');
}

function badRequest(message, code = 'VALIDATION_ERROR') {
  const err = new Error(message);
  err.code = code;
  err.status = 400;
  return err;
}

function notFound() {
  const err = new Error('找不到這張卡片');
  err.code = 'NOT_FOUND';
  err.status = 404;
  return err;
}

function mapCard(row) {
  if (!row) return null;
  return {
    id: row.id,
    cardType: row.card_type,
    front: row.front,
    back: row.back,
    sourceDoc: row.source_doc,
    pageNumber: row.page_number,
    courseId: row.course_id,
    documentId: row.document_id,
    easeFactor: Number(row.ease_factor),
    intervalDays: row.interval_days,
    repetitions: row.repetitions,
    lapses: row.lapses,
    dueAt: row.due_at,
    lastReviewedAt: row.last_reviewed_at,
    createdAt: row.created_at,
  };
}

/**
 * 加入卡片（記憶卡或錯題）。相同正面文字的卡片不會重複建立。
 * @returns {Promise<{ added: number, skipped: number, cards: object[] }>}
 */
export async function addCards({ userId, cards, courseId = null, documentId = null }, query = defaultQuery) {
  if (!Array.isArray(cards) || cards.length === 0) throw badRequest('請提供至少一張卡片');
  if (cards.length > 100) throw badRequest('一次最多加入 100 張卡片');

  const added = [];
  for (const card of cards) {
    const front = String(card?.front || '').trim();
    if (!front) continue;
    const cardType = card.cardType === 'quiz' ? 'quiz' : 'flashcard';
    const res = await query(
      `INSERT INTO review_cards (user_id, course_id, document_id, card_type, front, back, source_doc, page_number, front_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (user_id, card_type, front_hash) DO NOTHING
       RETURNING *;`,
      [
        userId,
        card.courseId || courseId || null,
        card.documentId || documentId || null,
        cardType,
        front.slice(0, 2000),
        String(card.back || '').slice(0, 4000),
        card.sourceDoc ? String(card.sourceDoc).slice(0, 255) : null,
        Number.isInteger(card.pageNumber) ? card.pageNumber : null,
        hashFront(front),
      ]
    );
    if (res.rows[0]) added.push(mapCard(res.rows[0]));
  }
  return { added: added.length, skipped: cards.length - added.length, cards: added };
}

/** 今天到期要複習的卡片（最早到期的優先） */
export async function listDueCards({ userId, courseId = null, limit = 20, now = new Date() }, query = defaultQuery) {
  const l = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  const params = [userId, now];
  let filter = '';
  if (courseId) {
    params.push(courseId);
    filter = ` AND course_id = $${params.length}`;
  }
  params.push(l);
  const res = await query(
    `SELECT * FROM review_cards
      WHERE user_id = $1 AND due_at <= $2${filter}
      ORDER BY due_at ASC
      LIMIT $${params.length};`,
    params
  );
  return res.rows.map(mapCard);
}

export async function listCards({ userId, courseId = null }, query = defaultQuery) {
  const params = [userId];
  let filter = '';
  if (courseId) {
    params.push(courseId);
    filter = ` AND course_id = $2`;
  }
  const res = await query(
    `SELECT * FROM review_cards WHERE user_id = $1${filter} ORDER BY due_at ASC LIMIT 500;`,
    params
  );
  return res.rows.map(mapCard);
}

/** 送出一次複習結果，更新排程並寫入複習紀錄 */
export async function reviewCard({ userId, cardId, grade, now = new Date() }, query = defaultQuery) {
  const g = Number(grade);
  if (!Number.isInteger(g) || g < 0 || g > 5) throw badRequest('grade 必須是 0~5 的整數');
  if (!UUID_RE.test(String(cardId))) throw notFound();

  const res = await query(`SELECT * FROM review_cards WHERE id = $1 AND user_id = $2;`, [cardId, userId]);
  const row = res.rows[0];
  if (!row) {
    const err = new Error('找不到這張卡片');
    err.code = 'NOT_FOUND';
    err.status = 404;
    throw err;
  }

  const next = sm2(
    {
      easeFactor: Number(row.ease_factor),
      intervalDays: row.interval_days,
      repetitions: row.repetitions,
      lapses: row.lapses,
    },
    g,
    now
  );

  const updated = await query(
    `UPDATE review_cards
        SET ease_factor = $3, interval_days = $4, repetitions = $5, lapses = $6,
            due_at = $7, last_reviewed_at = $8
      WHERE id = $1 AND user_id = $2
      RETURNING *;`,
    [cardId, userId, next.easeFactor, next.intervalDays, next.repetitions, next.lapses, next.dueAt, now]
  );
  await query(
    `INSERT INTO review_logs (card_id, user_id, grade, interval_days, ease_factor, reviewed_at)
     VALUES ($1, $2, $3, $4, $5, $6);`,
    [cardId, userId, g, next.intervalDays, next.easeFactor, now]
  );
  return mapCard(updated.rows[0]);
}

export async function deleteCard({ userId, cardId }, query = defaultQuery) {
  if (!UUID_RE.test(String(cardId))) throw notFound();
  const res = await query(`DELETE FROM review_cards WHERE id = $1 AND user_id = $2 RETURNING id;`, [cardId, userId]);
  if (res.rowCount === 0) {
    const err = new Error('找不到這張卡片');
    err.code = 'NOT_FOUND';
    err.status = 404;
    throw err;
  }
  return { id: cardId };
}

/** 複習統計：今日到期、總卡數、已熟記、近 30 天每日複習量與記得率 */
export async function getReviewStats({ userId, now = new Date() }, query = defaultQuery) {
  const totals = await query(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE due_at <= $2)::int AS due,
            COUNT(*) FILTER (WHERE interval_days >= 21)::int AS mature,
            COUNT(*) FILTER (WHERE repetitions = 0 AND last_reviewed_at IS NULL)::int AS new_cards
       FROM review_cards WHERE user_id = $1;`,
    [userId, now]
  );
  const daily = await query(
    `SELECT to_char(date_trunc('day', reviewed_at), 'YYYY-MM-DD') AS day,
            COUNT(*)::int AS reviews,
            COUNT(*) FILTER (WHERE grade >= 3)::int AS remembered
       FROM review_logs
      WHERE user_id = $1 AND reviewed_at >= $2::timestamptz - INTERVAL '30 days'
      GROUP BY 1 ORDER BY 1;`,
    [userId, now]
  );
  const t = totals.rows[0] || {};
  const reviews = daily.rows.reduce((s, r) => s + r.reviews, 0);
  const remembered = daily.rows.reduce((s, r) => s + r.remembered, 0);
  return {
    total: t.total || 0,
    due: t.due || 0,
    mature: t.mature || 0,
    newCards: t.new_cards || 0,
    last30Days: daily.rows,
    retentionRate: reviews > 0 ? Math.round((remembered / reviews) * 100) : null,
  };
}
