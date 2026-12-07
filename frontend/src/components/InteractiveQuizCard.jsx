import React, { useState } from 'react';

export default function InteractiveQuizCard({ questions = [] }) {
  const [answers, setAnswers] = useState({});
  const [submitted, setSubmitted] = useState(false);

  if (!Array.isArray(questions) || questions.length === 0) return null;

  const score = questions.reduce((acc, q, idx) => (
    acc + (answers[idx] === q.correctIndex ? 1 : 0)
  ), 0);

  function handleSelect(qIdx, oIdx) {
    if (submitted) return;
    setAnswers((prev) => ({ ...prev, [qIdx]: oIdx }));
  }

  function handleReset() {
    setAnswers({});
    setSubmitted(false);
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
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ fontWeight: 700, fontSize: '0.95rem', color: 'var(--primary)' }}>
          🎯 互動式隨堂測驗（共 {questions.length} 題）
        </div>
        {submitted && (
          <span style={{
            padding: '0.2rem 0.65rem',
            borderRadius: '9999px',
            fontSize: '0.8rem',
            fontWeight: 700,
            backgroundColor: score >= Math.ceil(questions.length * 0.6) ? 'var(--success-bg)' : 'var(--warning-bg)',
            color: score >= Math.ceil(questions.length * 0.6) ? 'var(--success)' : 'var(--warning)',
          }}>
            得分：{score} / {questions.length}
          </span>
        )}
      </div>

      {questions.map((q, qIdx) => {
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
            <div style={{ fontWeight: 600, fontSize: '0.88rem', marginBottom: '0.55rem', color: 'var(--text-main)' }}>
              {qIdx + 1}. {q.question}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
              {(q.options || []).map((opt, oIdx) => {
                const isSelected = chosen === oIdx;
                const isCorrect = q.correctIndex === oIdx;
                let bg = 'var(--surface-color)';
                let border = 'var(--border-color)';
                let color = 'var(--text-main)';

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
                      color,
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
      })}

      <div style={{ display: 'flex', gap: '0.5rem' }}>
        {!submitted ? (
          <button
            type="button"
            className="primary"
            onClick={() => setSubmitted(true)}
            disabled={Object.keys(answers).length === 0}
            style={{ fontSize: '0.8rem', padding: '0.4rem 0.85rem' }}
          >
            完成並計算總分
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
    </div>
  );
}
