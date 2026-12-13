import React, { useState, useEffect } from 'react';

export const MISTAKE_STORAGE_KEY = 'ai_lecture_mistake_notebook';

export function readMistakeNotebook() {
  try {
    const raw = localStorage.getItem(MISTAKE_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveMistakesToNotebook(newMistakes) {
  if (!Array.isArray(newMistakes) || newMistakes.length === 0) return readMistakeNotebook();
  const existing = readMistakeNotebook();
  const map = new Map(existing.map((m) => [m.question, m]));
  for (const item of newMistakes) {
    map.set(item.question, {
      ...item,
      recordedAt: new Date().toISOString(),
    });
  }
  const merged = Array.from(map.values()).slice(0, 100);
  localStorage.setItem(MISTAKE_STORAGE_KEY, JSON.stringify(merged));
  return merged;
}

export function removeMistakesByQuestions(questionTexts) {
  const removeSet = new Set(questionTexts);
  const next = readMistakeNotebook().filter((m) => !removeSet.has(m.question));
  localStorage.setItem(MISTAKE_STORAGE_KEY, JSON.stringify(next));
  return next;
}

function normalizeSavedAnswers(savedAnswers) {
  if (!savedAnswers) return {};
  if (Array.isArray(savedAnswers)) {
    const out = {};
    savedAnswers.forEach((val, idx) => {
      if (val !== null && val !== undefined) out[idx] = Number(val);
    });
    return out;
  }
  if (typeof savedAnswers === 'object') {
    const out = {};
    Object.entries(savedAnswers).forEach(([k, val]) => {
      if (val !== null && val !== undefined) out[Number(k)] = Number(val);
    });
    return out;
  }
  return {};
}

export default function InteractiveQuizCard({
  questions = [],
  scopeLabel = '一般練習',
  quizId = null,
  isFinalized = false,
  savedAnswers = null,
  savedScore = null,
  onScoreRecorded,
  onCreateWrongFlashcards,
}) {
  const persistedLocked = Boolean(isFinalized || (savedScore !== null && savedScore !== undefined));
  const [answers, setAnswers] = useState(() => (persistedLocked ? normalizeSavedAnswers(savedAnswers) : {}));
  const [submitted, setSubmitted] = useState(persistedLocked);
  const [lastWrongItems, setLastWrongItems] = useState([]);
  const [creatingWrongDeck, setCreatingWrongDeck] = useState(false);

  useEffect(() => {
    const locked = Boolean(isFinalized || (savedScore !== null && savedScore !== undefined));
    const restored = locked ? normalizeSavedAnswers(savedAnswers) : {};
    setAnswers(restored);
    setSubmitted(locked);

    if (locked && Array.isArray(questions) && questions.length > 0 && Object.keys(restored).length > 0) {
      const wrongOnes = [];
      questions.forEach((q, idx) => {
        if (restored[idx] !== q.correctIndex) {
          wrongOnes.push({
            question: q.question,
            options: q.options,
            correctIndex: q.correctIndex,
            explanation: q.explanation,
            category: q.category || scopeLabel || '一般練習',
          });
        }
      });
      setLastWrongItems(wrongOnes);
    } else {
      setLastWrongItems([]);
    }
  }, [quizId, questions, isFinalized, savedAnswers, savedScore, scopeLabel]);

  const activeQuestions = questions;
  const isLocked = Boolean(submitted || persistedLocked);

  if (!Array.isArray(activeQuestions) || activeQuestions.length === 0) {
    return null;
  }

  const computedScore = activeQuestions.reduce((acc, q, idx) => (
    acc + (answers[idx] === q.correctIndex ? 1 : 0)
  ), 0);
  const score = (persistedLocked && savedScore !== null && savedScore !== undefined && Object.keys(answers).length === 0)
    ? savedScore
    : computedScore;

  function handleSelect(qIdx, oIdx) {
    if (isLocked) return;
    setAnswers((prev) => ({ ...prev, [qIdx]: oIdx }));
  }

  function handleSubmitQuiz() {
    if (isLocked) return;
    setSubmitted(true);
    const wrongOnes = [];

    activeQuestions.forEach((q, idx) => {
      const chosen = answers[idx];
      if (chosen !== q.correctIndex) {
        wrongOnes.push({
          question: q.question,
          options: q.options,
          correctIndex: q.correctIndex,
          explanation: q.explanation,
          category: q.category || scopeLabel || '一般練習',
        });
      }
    });

    setLastWrongItems(wrongOnes);
    if (onScoreRecorded) {
      onScoreRecorded(activeQuestions.length - wrongOnes.length, answers);
    }
  }

  return (
    <div style={{
      marginTop: '0.65rem',
      padding: '1rem',
      borderRadius: '10px',
      backgroundColor: 'var(--surface-color)',
      border: '1px solid var(--border-color)',
      display: 'flex',
      flexDirection: 'column',
      gap: '0.85rem',
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
        <div style={{ fontWeight: 700, fontSize: '0.95rem', color: 'var(--primary)' }}>
          {`🎯 互動式隨堂測驗（共 ${activeQuestions.length} 題）`}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
          {isLocked && (
            <span style={{
              padding: '0.2rem 0.6rem',
              borderRadius: '9999px',
              fontSize: '0.75rem',
              fontWeight: 600,
              backgroundColor: 'var(--surface-muted)',
              color: 'var(--text-muted)',
              border: '1px solid var(--border-color)',
            }}>
              🔒 已交卷定型（唯讀檢視）
            </span>
          )}
          {isLocked && lastWrongItems.length > 0 && onCreateWrongFlashcards && (
            <button
              type="button"
              disabled={creatingWrongDeck}
              onClick={async () => {
                try {
                  setCreatingWrongDeck(true);
                  await onCreateWrongFlashcards(lastWrongItems);
                } finally {
                  setCreatingWrongDeck(false);
                }
              }}
              style={{
                fontSize: '0.75rem',
                padding: '0.28rem 0.65rem',
                borderRadius: '6px',
                border: '1px solid var(--primary)',
                backgroundColor: 'var(--primary)',
                color: '#ffffff',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {creatingWrongDeck ? '生成中...' : `🃏 將錯題生成記憶卡（${lastWrongItems.length} 題）`}
            </button>
          )}
          {isLocked && activeQuestions.length > 0 && (
            <span style={{
              padding: '0.2rem 0.65rem',
              borderRadius: '9999px',
              fontSize: '0.8rem',
              fontWeight: 700,
              backgroundColor: score >= Math.ceil(activeQuestions.length * 0.6) ? 'var(--success-bg)' : 'var(--warning-bg)',
              color: score >= Math.ceil(activeQuestions.length * 0.6) ? 'var(--success)' : 'var(--warning)',
            }}>
              得分：{score} / {activeQuestions.length}
            </span>
          )}
        </div>
      </div>

      {activeQuestions.map((q, qIdx) => {
        const chosen = answers[qIdx];
        return (
          <div
            key={qIdx}
            style={{
              padding: '0.75rem 0.9rem',
              borderRadius: '8px',
              backgroundColor: 'var(--surface-muted)',
              border: '1px solid var(--border-color)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
              <div style={{ fontWeight: 600, fontSize: '0.88rem', color: 'var(--text-main)' }}>
                {qIdx + 1}. {q.question}
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
              {(q.options || []).map((opt, oIdx) => {
                const isSelected = chosen === oIdx;
                const isCorrect = q.correctIndex === oIdx;
                let bg = 'var(--surface-color)';
                let border = 'var(--border-color)';

                if (isLocked) {
                  if (isCorrect) {
                    bg = 'var(--success-bg)';
                    border = 'var(--success)';
                  } else if (isSelected && !isCorrect) {
                    bg = 'var(--danger-bg)';
                    border = 'var(--danger)';
                  }
                } else if (isSelected) {
                  bg = 'var(--primary-light)';
                  border = 'var(--primary)';
                }

                return (
                  <button
                    key={oIdx}
                    type="button"
                    disabled={isLocked}
                    onClick={isLocked ? undefined : () => handleSelect(qIdx, oIdx)}
                    style={{
                      textAlign: 'left',
                      padding: '0.45rem 0.65rem',
                      borderRadius: '6px',
                      backgroundColor: bg,
                      border: `1px solid ${border}`,
                      color: 'var(--text-main)',
                      fontSize: '0.83rem',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '0.5rem',
                      cursor: isLocked ? 'default' : 'pointer',
                      opacity: 1,
                    }}
                  >
                    <span>{opt}</span>
                    {isLocked && isCorrect && (
                      <span style={{ color: 'var(--success)', fontWeight: 700, fontSize: '0.78rem' }}>✓ 正確</span>
                    )}
                    {isLocked && isSelected && !isCorrect && (
                      <span style={{ color: 'var(--danger)', fontWeight: 700, fontSize: '0.78rem' }}>✗ 你的答案</span>
                    )}
                  </button>
                );
              })}
            </div>

            {isLocked && q.explanation && (
              <div style={{
                marginTop: '0.5rem',
                padding: '0.45rem 0.65rem',
                borderRadius: '6px',
                backgroundColor: 'var(--surface-color)',
                border: '1px solid var(--border-color)',
                fontSize: '0.78rem',
                color: 'var(--text-muted)',
              }}>
                <strong style={{ color: 'var(--text-main)' }}>解析：</strong>{q.explanation}
              </div>
            )}
          </div>
        );
      })}

      {activeQuestions.length > 0 && !isLocked && (
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <button
            type="button"
            className="primary"
            onClick={handleSubmitQuiz}
            disabled={Object.keys(answers).length === 0}
            style={{ fontSize: '0.8rem', padding: '0.4rem 0.85rem' }}
          >
            批改並記錄錯題
          </button>
        </div>
      )}
    </div>
  );
}
