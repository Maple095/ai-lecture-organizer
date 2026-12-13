import { v4 as uuidv4 } from 'uuid';
import { query } from '../db/index.js';

export async function listSavedQuizzes({ userId }) {
  const res = await query(
    `SELECT id, user_id, course_id, title, questions, last_score, user_answers, is_finalized, created_at
     FROM saved_quizzes
     WHERE user_id = $1
     ORDER BY created_at DESC
     LIMIT 30;`,
    [userId]
  );
  return res.rows;
}

export async function createSavedQuiz({ userId, courseId = null, title, questions = [], lastScore = null }) {
  const id = uuidv4();
  const cleanTitle = String(title || '隨堂測驗').trim().slice(0, 255);
  const safeQuestions = Array.isArray(questions) ? questions : [];
  const res = await query(
    `INSERT INTO saved_quizzes (id, user_id, course_id, title, questions, last_score)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6)
     RETURNING id, user_id, course_id, title, questions, last_score, user_answers, is_finalized, created_at;`,
    [id, userId, courseId || null, cleanTitle, JSON.stringify(safeQuestions), lastScore]
  );
  return res.rows[0];
}

export async function updateSavedQuizScore({ id, userId, lastScore, userAnswers = null }) {
  const existingRes = await query(
    `SELECT id, last_score, is_finalized
     FROM saved_quizzes
     WHERE id = $1 AND user_id = $2;`,
    [id, userId]
  );
  if (existingRes.rowCount === 0) {
    const err = new Error('查無此測驗紀錄或無權限更新');
    err.code = 'QUIZ_NOT_FOUND';
    err.status = 404;
    throw err;
  }

  const existing = existingRes.rows[0];
  if (existing.is_finalized === true || (existing.last_score !== null && existing.last_score !== undefined)) {
    const err = new Error('此測驗已交卷定型，無法修改或重新作答');
    err.code = 'QUIZ_ALREADY_FINALIZED';
    err.status = 403;
    throw err;
  }

  const scoreVal = Number.isFinite(Number(lastScore)) ? Math.max(0, Math.floor(Number(lastScore))) : null;
  const safeAnswers = userAnswers && typeof userAnswers === 'object' ? userAnswers : {};
  const res = await query(
    `UPDATE saved_quizzes
     SET last_score = $1,
         user_answers = $2::jsonb,
         is_finalized = TRUE
     WHERE id = $3 AND user_id = $4
     RETURNING id, user_id, course_id, title, questions, last_score, user_answers, is_finalized, created_at;`,
    [scoreVal, JSON.stringify(safeAnswers), id, userId]
  );
  return res.rows[0];
}

export async function deleteSavedQuiz({ id, userId }) {
  const res = await query(
    'DELETE FROM saved_quizzes WHERE id = $1 AND user_id = $2 RETURNING id;',
    [id, userId]
  );
  if (res.rowCount === 0) {
    const err = new Error('查無此測驗紀錄或無權限刪除');
    err.code = 'QUIZ_NOT_FOUND';
    err.status = 404;
    throw err;
  }
  return { deletedId: id };
}

export async function listSavedFlashcardDecks({ userId }) {
  const res = await query(
    `SELECT id, user_id, course_id, title, source_type, cards, created_at
     FROM saved_flashcard_decks
     WHERE user_id = $1
     ORDER BY created_at DESC
     LIMIT 30;`,
    [userId]
  );
  return res.rows;
}

export async function createSavedFlashcardDeck({
  userId,
  courseId = null,
  title,
  sourceType = 'generated',
  cards = [],
}) {
  const id = uuidv4();
  const cleanTitle = String(title || '翻面記憶卡').trim().slice(0, 255);
  const cleanSourceType = sourceType === 'wrong_answer' ? 'wrong_answer' : 'generated';
  const safeCards = Array.isArray(cards) ? cards : [];
  const res = await query(
    `INSERT INTO saved_flashcard_decks (id, user_id, course_id, title, source_type, cards)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)
     RETURNING id, user_id, course_id, title, source_type, cards, created_at;`,
    [id, userId, courseId || null, cleanTitle, cleanSourceType, JSON.stringify(safeCards)]
  );
  return res.rows[0];
}

export async function updateSavedFlashcardDeck({ id, userId, cards = [] }) {
  const safeCards = Array.isArray(cards) ? cards : [];
  const res = await query(
    `UPDATE saved_flashcard_decks
     SET cards = $1::jsonb
     WHERE id = $2 AND user_id = $3
     RETURNING id, user_id, course_id, title, source_type, cards, created_at;`,
    [JSON.stringify(safeCards), id, userId]
  );
  if (res.rowCount === 0) {
    const err = new Error('查無此記憶卡組或無權限更新');
    err.code = 'FLASHCARD_DECK_NOT_FOUND';
    err.status = 404;
    throw err;
  }
  return res.rows[0];
}

export async function deleteSavedFlashcardDeck({ id, userId }) {
  const res = await query(
    'DELETE FROM saved_flashcard_decks WHERE id = $1 AND user_id = $2 RETURNING id;',
    [id, userId]
  );
  if (res.rowCount === 0) {
    const err = new Error('查無此記憶卡組或無權限刪除');
    err.code = 'FLASHCARD_DECK_NOT_FOUND';
    err.status = 404;
    throw err;
  }
  return { deletedId: id };
}
