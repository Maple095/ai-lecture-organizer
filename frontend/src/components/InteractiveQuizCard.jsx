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

export default function InteractiveQuizCard({
  questions = [],
  scopeLabel = '一般練習',
  quizId = null,
  onScoreRecorded,
  onCreateWrongFlashcards,
}) {
  const [answers, setAnswers] = useState({});
  const [submitted, setSubmitted] = useState(false);
  const [practicingMistakes, setPracticingMistakes] = useState(false);
  const [mistakes, setMistakes] = useState(() => readMistakeNotebook());
  const [mistakeNotice, setMistakeNotice] = useState('');
  const [lastWrongItems, setLastWrongItems] = useState([]);
  const [creatingWrongDeck, setCreatingWrongDeck] = useState(false);

  useEffect(() => {
    setMistakes(readMistakeNotebook());
    setAnswers({});
    setSubmitted(false);
    setMistakeNotice('');
    setLastWrongItems([]);
  }, [quizId, questions]);

  const activeQuestions = practicingMistakes ? mistakes : questions;

  if (!Array.isArray(activeQuestions) || activeQuestions.length === 0) {
    if (!practicingMistakes) return null;
  }

  const score = activeQuestions.reduce((acc, q, idx) => (
    acc + (answers[idx] === q.correctIndex ? 1 : 0)
  ), 0);

  function handleSelect(qIdx, oIdx) {
    if (submitted) return;
    setAnswers((prev) => ({ ...prev, [qIdx]: oIdx }));
  }

  function handleSubmitQuiz() {
    setSubmitted(true);
    const wrongOnes = [];
    const correctedOnes = [];

    activeQuestions.forEach((q, idx) => {
      const chosen = answers[idx];
      if (chosen === q.correctIndex) {
        if (practicingMistakes) correctedOnes.push(q.question);
      } else {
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
    if (!practicingMistakes && onScoreRecorded) {
      onScoreRecorded(activeQuestions.length - wrongOnes.length);
    }

    if (practicingMistakes && correctedOnes.length > 0) {
      const updated = removeMistakesByQuestions(correctedOnes);
      setMistakes(updated);
      setMistakeNotice(`太棒了！已將答對的 ${correctedOnes.length} 題移出錯題複習本。`);
    } else if (!practicingMistakes && wrongOnes.length > 0) {
      const updated = saveMistakesToNotebook(wrongOnes);
      setMistakes(updated);
      setMistakeNotice(`已自動將答錯的 ${wrongOnes.length} 題收錄至「📕 錯題複習本」。`);
    } else {
      setMistakeNotice('');
    }
  }

  function handleReset() {
    setAnswers({});
    setSubmitted(false);
    setMistakeNotice('');
  }

  function switchMistakeMode(enable) {
    setPracticingMistakes(enable);
    setAnswers({});
    setSubmitted(false);
    setMistakeNotice('');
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
          {practicingMistakes
            ? `📕 錯題複習本（共 ${activeQuestions.length} 題）`
            : `🎯 互動式隨堂測驗（共 ${activeQuestions.length} 題）`}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
          {submitted && lastWrongItems.length > 0 && onCreateWrongFlashcards && (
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
          {mistakes.length > 0 && !practicingMistakes && (
            <button
              type="button"
              className="secondary"
              onClick={() => switchMistakeMode(true)}
              style={{ fontSize: '0.75rem', padding: '0.25rem 0.6rem', color: 'var(--danger)', borderColor: 'var(--danger)' }}
            >
              📕 重練錯題（{mistakes.length} 題）
            </button>
          )}
          {practicingMistakes && (
            <button
              type="button"
              className="secondary"
              onClick={() => switchMistakeMode(false)}
              style={{ fontSize: '0.75rem', padding: '0.25rem 0.6rem' }}
            >
              ← 返回本次測驗
            </button>
          )}
          {submitted && activeQuestions.length > 0 && (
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

      {mistakeNotice && (
        <div style={{
          padding: '0.45rem 0.7rem',
          borderRadius: '6px',
          fontSize: '0.78rem',
          fontWeight: 600,
          backgroundColor: 'var(--primary-light)',
          color: 'var(--primary)',
          border: '1px solid var(--primary-border)',
        }}>
          {mistakeNotice}
        </div>
      )}

      {activeQuestions.length === 0 ? (
        <div style={{ padding: '1.25rem', textAlign: 'center', fontSize: '0.85rem', color: 'var(--success)' }}>
          🎉 目前錯題複習本已全部清空！
        </div>
      ) : (
        activeQuestions.map((q, qIdx) => {
          const chosen = answers[qIdx];
          const hasChosen = chosen !== undefined;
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
                {q.category && practicingMistakes && (
                  <span style={{ fontSize: '0.68rem', padding: '0.1rem 0.4rem', borderRadius: '9999px', backgroundColor: 'var(--primary-light)', color: 'var(--primary)', flexShrink: 0 }}>
                    {q.category}
                  </span>
                )}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                {(q.options || []).map((opt, oIdx) => {
                  const isSelected = chosen === oIdx;
                  const isCorrect = q.correctIndex === oIdx;
                  let bg = 'var(--surface-color)';
                  let border = 'var(--border-color)';

                  if (submitted || hasChosen) {
                    if (isCorrect && (submitted || isSelected)) {
                      bg = 'var(--success-bg)';
                      border = 'var(--success)';
                    } else if (isSelected && !isCorrect) {
                      bg = 'var(--danger-bg)';
                      border = 'var(--danger)';
                    } else if (submitted && isCorrect) {
                      bg = 'var(--success-bg)';
                      border = 'var(--success)';
                    }
                  } else if (isSelected) {
                    bg = 'var(--primary-light)';
                    border = 'var(--primary)';
                  }

                  return (
                    <button
                      key={oIdx}
                      type="button"
                      onClick={() => handleSelect(qIdx, oIdx)}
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
                      }}
                    >
                      <span>{opt}</span>
                      {(submitted || isSelected) && isCorrect && (
                        <span style={{ color: 'var(--success)', fontWeight: 700, fontSize: '0.78rem' }}>✓ 正確</span>
                      )}
                      {(submitted || isSelected) && isSelected && !isCorrect && (
                        <span style={{ color: 'var(--danger)', fontWeight: 700, fontSize: '0.78rem' }}>✕ 錯誤</span>
                      )}
                    </button>
                  );
                })}
              </div>

              {(submitted || hasChosen) && q.explanation && (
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
        })
      )}

      {activeQuestions.length > 0 && (
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          {!submitted ? (
            <button
              type="button"
              className="primary"
              onClick={handleSubmitQuiz}
              disabled={Object.keys(answers).length === 0}
              style={{ fontSize: '0.8rem', padding: '0.4rem 0.85rem' }}
            >
              批改並記錄錯題
            </button>
          ) : (
            <button
              type="button"
              className="secondary"
              onClick={handleReset}
              style={{ fontSize: '0.8rem', padding: '0.4rem 0.85rem' }}
            >
              🔄 重新作答
            </button>
          )}
        </div>
      )}
    </div>
  );
}
