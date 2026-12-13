import { jest } from '@jest/globals';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db/index.js';

describe('Saved Quizzes & Flashcard Decks Persistence API Tests', () => {
  const mockUserId = 'study-persist-user-1';
  let authApp;

  beforeAll(() => {
    authApp = createApp({
      testUser: {
        id: mockUserId,
        email: 'study@test.com',
        displayName: 'Study User',
      },
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('GET/POST/PATCH/DELETE /api/chat/saved-quizzes persists quizzes, user_answers, and finalizes on submit', async () => {
    const sampleQuiz = {
      id: 'quiz-1',
      user_id: mockUserId,
      course_id: null,
      title: '統計學 - 隨堂測驗',
      questions: [{ question: 'Q1', options: ['A', 'B', 'C', 'D'], correctIndex: 0, explanation: 'Ans A' }],
      last_score: null,
      user_answers: null,
      is_finalized: false,
      created_at: '2026-12-14T00:00:00Z',
    };

    jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
      if (typeof sql === 'string' && sql.includes('INSERT INTO saved_quizzes')) {
        return { rowCount: 1, rows: [sampleQuiz] };
      }
      if (typeof sql === 'string' && sql.includes('WHERE id = $1 AND user_id = $2')) {
        return { rowCount: 1, rows: [{ id: 'quiz-1', last_score: null, is_finalized: false }] };
      }
      if (typeof sql === 'string' && sql.includes('FROM saved_quizzes')) {
        return { rowCount: 1, rows: [sampleQuiz] };
      }
      if (typeof sql === 'string' && sql.includes('UPDATE saved_quizzes')) {
        return {
          rowCount: 1,
          rows: [{ ...sampleQuiz, last_score: 4, user_answers: { 0: 0 }, is_finalized: true }],
        };
      }
      if (typeof sql === 'string' && sql.includes('DELETE FROM saved_quizzes')) {
        return { rowCount: 1, rows: [{ id: 'quiz-1' }] };
      }
      return { rowCount: 0, rows: [] };
    });

    const createRes = await request(authApp)
      .post('/api/chat/saved-quizzes')
      .send({ title: sampleQuiz.title, questions: sampleQuiz.questions });
    expect(createRes.status).toBe(201);
    expect(createRes.body.data.id).toBe('quiz-1');

    const listRes = await request(authApp).get('/api/chat/saved-quizzes');
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.items).toHaveLength(1);

    const patchRes = await request(authApp)
      .patch('/api/chat/saved-quizzes/quiz-1')
      .send({ lastScore: 4, userAnswers: { 0: 0 } });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.last_score).toBe(4);
    expect(patchRes.body.data.is_finalized).toBe(true);
    expect(patchRes.body.data.user_answers).toEqual({ 0: 0 });

    const delRes = await request(authApp).delete('/api/chat/saved-quizzes/quiz-1');
    expect(delRes.status).toBe(200);
    expect(delRes.body.data.deletedId).toBe('quiz-1');
  });

  test('PATCH /api/chat/saved-quizzes/:id returns 403 when quiz is already finalized', async () => {
    jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
      if (typeof sql === 'string' && sql.includes('WHERE id = $1 AND user_id = $2')) {
        return { rowCount: 1, rows: [{ id: 'quiz-locked', last_score: 3, is_finalized: true }] };
      }
      return { rowCount: 0, rows: [] };
    });

    const res = await request(authApp)
      .patch('/api/chat/saved-quizzes/quiz-locked')
      .send({ lastScore: 5, userAnswers: { 0: 1 } });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('QUIZ_ALREADY_FINALIZED');
  });

  test('GET/POST/PATCH/DELETE /api/chat/saved-flashcards persists generated and wrong_answer decks', async () => {
    const wrongDeck = {
      id: 'deck-wrong-1',
      user_id: mockUserId,
      course_id: null,
      title: '🔥 錯題複習記憶卡 - 統計學',
      source_type: 'wrong_answer',
      cards: [{ id: 'c1', front: 'Q1', back: 'Ans', mastered: false, sourceRef: '錯題複習' }],
      created_at: '2026-12-14T00:00:00Z',
    };

    jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
      if (typeof sql === 'string' && sql.includes('INSERT INTO saved_flashcard_decks')) {
        return { rowCount: 1, rows: [wrongDeck] };
      }
      if (typeof sql === 'string' && sql.includes('FROM saved_flashcard_decks')) {
        return { rowCount: 1, rows: [wrongDeck] };
      }
      if (typeof sql === 'string' && sql.includes('UPDATE saved_flashcard_decks')) {
        return {
          rowCount: 1,
          rows: [{ ...wrongDeck, cards: [{ ...wrongDeck.cards[0], mastered: true }] }],
        };
      }
      if (typeof sql === 'string' && sql.includes('DELETE FROM saved_flashcard_decks')) {
        return { rowCount: 1, rows: [{ id: 'deck-wrong-1' }] };
      }
      return { rowCount: 0, rows: [] };
    });

    const createRes = await request(authApp)
      .post('/api/chat/saved-flashcards')
      .send({ title: wrongDeck.title, sourceType: 'wrong_answer', cards: wrongDeck.cards });
    expect(createRes.status).toBe(201);
    expect(createRes.body.data.source_type).toBe('wrong_answer');

    const listRes = await request(authApp).get('/api/chat/saved-flashcards');
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.items).toHaveLength(1);

    const patchRes = await request(authApp)
      .patch('/api/chat/saved-flashcards/deck-wrong-1')
      .send({ cards: [{ ...wrongDeck.cards[0], mastered: true }] });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.cards[0].mastered).toBe(true);

    const delRes = await request(authApp).delete('/api/chat/saved-flashcards/deck-wrong-1');
    expect(delRes.status).toBe(200);
    expect(delRes.body.data.deletedId).toBe('deck-wrong-1');
  });
});
