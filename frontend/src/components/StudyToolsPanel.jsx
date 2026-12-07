import React, { useState, useEffect } from 'react';
import MarkdownRenderer from './MarkdownRenderer';
import { apiFetch } from '../utils/api';

export default function StudyToolsPanel({ courses = [] }) {
  const [scopeType, setScopeType] = useState('all'); // 'all' | 'course' | 'document'
  const [selectedCourseId, setSelectedCourseId] = useState('');
  const [selectedDocumentId, setSelectedDocumentId] = useState('');
  const [documents, setDocuments] = useState([]);
  const [topic, setTopic] = useState('');

  const [loadingMode, setLoadingMode] = useState(''); // '' | 'notes' | 'quiz'
  const [error, setError] = useState('');

  // 學習筆記狀態
  const [activeNote, setActiveNote] = useState(null);
  const [savedNotes, setSavedNotes] = useState([]);

  // 5 題隨堂測驗狀態
  const [quizQuestions, setQuizQuestions] = useState([]);
  const [answers, setAnswers] = useState({});
  const [quizSubmitted, setQuizSubmitted] = useState(false);

  useEffect(() => {
    async function loadInitial() {
      try {
        const [docRes, notesRes] = await Promise.all([
          apiFetch('/api/documents?page=1&limit=100'),
          apiFetch('/api/chat/study-notes'),
        ]);
        if (docRes.ok) {
          const dj = await docRes.json();
          if (dj.success) setDocuments(dj.data?.items || []);
        }
        if (notesRes.ok) {
          const nj = await notesRes.json();
          if (nj.success) setSavedNotes(nj.data?.items || []);
        }
      } catch {
        // ignore initial fetch error
      }
    }
    loadInitial();
  }, []);

  function buildRequestPayload() {
    const payload = {};
    if (scopeType === 'course' && selectedCourseId) payload.courseId = selectedCourseId;
    if (scopeType === 'document' && selectedDocumentId) payload.documentId = selectedDocumentId;
    if (topic.trim()) payload.topic = topic.trim();

    const apiKey = sessionStorage.getItem('custom_ai_api_key') || '';
    const baseUrl = sessionStorage.getItem('custom_ai_base_url') || '';
    const model = sessionStorage.getItem('custom_ai_model') || '';
    if (apiKey.trim()) {
      payload.apiKey = apiKey.trim();
      if (baseUrl.trim()) payload.baseUrl = baseUrl.trim();
      if (model.trim()) payload.model = /^gemini-1\.5/.test(model.trim()) ? 'gemini-2.5-flash' : model.trim();
    }
    return payload;
  }

  async function handleGenerateNotes() {
    if (loadingMode) return;
    setError('');
    try {
      setLoadingMode('notes');
      const res = await apiFetch('/api/chat/study-notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildRequestPayload()),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || '生成學習筆記失敗');
      }
      setActiveNote(json.data.note);
      setSavedNotes((prev) => [json.data.note, ...prev]);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoadingMode('');
    }
  }

  async function handleDeleteNote(noteId, e) {
    e.stopPropagation();
    try {
      const res = await apiFetch(`/api/chat/study-notes/${noteId}`, { method: 'DELETE' });
      if (res.ok) {
        setSavedNotes((prev) => prev.filter((n) => n.id !== noteId));
        if (activeNote?.id === noteId) setActiveNote(null);
      }
    } catch {
      // ignore delete error
    }
  }

  async function handleGenerateQuiz() {
    if (loadingMode) return;
    setError('');
    try {
      setLoadingMode('quiz');
      setQuizSubmitted(false);
      setAnswers({});
      const res = await apiFetch('/api/chat/quiz', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildRequestPayload()),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || '生成隨堂測驗失敗');
      }
      setQuizQuestions(json.data.questions || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoadingMode('');
    }
  }

  const scoreCount = quizQuestions.reduce((acc, q, idx) => {
    return acc + (answers[idx] === q.correctIndex ? 1 : 0);
  }, 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      {/* 控制面板 */}
      <div className="card">
        <h3 style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--primary)', marginBottom: '0.35rem' }}>
          📝 AI 學習筆記與 5 題隨堂測驗
        </h3>
        <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginBottom: '1rem' }}>
          依據您的講義自動整理結構化重點筆記，或產生 5 題單選隨堂測驗即時檢驗學習成效（沿用 AI 問答面板之 API Key 設定）。
        </p>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.85rem' }}>
          <select
            value={scopeType}
            onChange={(e) => setScopeType(e.target.value)}
            style={{
              padding: '0.45rem 0.6rem',
              borderRadius: '6px',
              border: '1px solid var(--border-color)',
              fontSize: '0.85rem',
              backgroundColor: '#ffffff',
            }}
          >
            <option value="all">全部已上傳講義</option>
            <option value="course">指定課程資料夾</option>
            <option value="document">指定單一講義</option>
          </select>

          {scopeType === 'course' && (
            <select
              value={selectedCourseId}
              onChange={(e) => setSelectedCourseId(e.target.value)}
              style={{
                flex: '1 1 180px',
                padding: '0.45rem 0.6rem',
                borderRadius: '6px',
                border: '1px solid var(--border-color)',
                fontSize: '0.85rem',
                backgroundColor: '#ffffff',
              }}
            >
              <option value="">-- 請選擇課程 --</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          )}

          {scopeType === 'document' && (
            <select
              value={selectedDocumentId}
              onChange={(e) => setSelectedDocumentId(e.target.value)}
              style={{
                flex: '1 1 200px',
                padding: '0.45rem 0.6rem',
                borderRadius: '6px',
                border: '1px solid var(--border-color)',
                fontSize: '0.85rem',
                backgroundColor: '#ffffff',
              }}
            >
              <option value="">-- 請選擇講義 --</option>
              {documents.map((d) => (
                <option key={d.id} value={d.id}>{d.original_filename}</option>
              ))}
            </select>
          )}

          <input
            type="text"
            placeholder="指定主題關鍵字（選填，留空則涵蓋範圍內重點）"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            style={{
              flex: '2 1 220px',
              padding: '0.45rem 0.7rem',
              borderRadius: '6px',
              border: '1px solid var(--border-color)',
              fontSize: '0.85rem',
            }}
          />
        </div>

        {error && (
          <div style={{
            backgroundColor: '#fef2f2',
            border: '1px solid #fecaca',
            color: 'var(--danger)',
            padding: '0.6rem 0.75rem',
            borderRadius: '6px',
            fontSize: '0.85rem',
            marginBottom: '0.85rem',
          }}>
            {error}
          </div>
        )}

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem' }}>
          <button
            type="button"
            className="primary"
            disabled={Boolean(loadingMode)}
            onClick={handleGenerateNotes}
            style={{ fontSize: '0.875rem', padding: '0.5rem 1rem' }}
          >
            {loadingMode === 'notes' ? '⏳ 正在整理筆記...' : '📝 一鍵生成學習筆記'}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={Boolean(loadingMode)}
            onClick={handleGenerateQuiz}
            style={{ fontSize: '0.875rem', padding: '0.5rem 1rem', borderColor: '#93c5fd', color: 'var(--primary)' }}
          >
            {loadingMode === 'quiz' ? '⏳ 正在命題中...' : '🎯 生成 5 題隨堂測驗'}
          </button>
        </div>
      </div>

      {/* 互動式 5 題隨堂測驗區塊 */}
      {quizQuestions.length > 0 && (
        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
            <h4 style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--primary)', margin: 0 }}>
              🎯 隨堂測驗 ({quizQuestions.length} 題)
            </h4>
            {quizSubmitted && (
              <span style={{
                padding: '0.25rem 0.75rem',
                borderRadius: '9999px',
                fontSize: '0.85rem',
                fontWeight: 700,
                backgroundColor: scoreCount >= 4 ? '#dcfce7' : '#fef3c7',
                color: scoreCount >= 4 ? '#15803d' : '#b45309',
              }}>
                得分：{scoreCount} / {quizQuestions.length}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            {quizQuestions.map((q, qIdx) => {
              const userAns = answers[qIdx];
              return (
                <div
                  key={qIdx}
                  style={{
                    padding: '0.9rem 1rem',
                    borderRadius: 'var(--radius)',
                    border: '1px solid var(--border-color)',
                    backgroundColor: '#f8fafc',
                  }}
                >
                  <div style={{ fontWeight: 600, fontSize: '0.92rem', marginBottom: '0.6rem' }}>
                    {qIdx + 1}. {q.question}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                    {q.options.map((opt, oIdx) => {
                      const isSelected = userAns === oIdx;
                      const isCorrect = q.correctIndex === oIdx;
                      let bg = '#ffffff';
                      let border = '#cbd5e1';
                      if (quizSubmitted) {
                        if (isCorrect) {
                          bg = '#dcfce7';
                          border = '#22c55e';
                        } else if (isSelected && !isCorrect) {
                          bg = '#fee2e2';
                          border = '#ef4444';
                        }
                      } else if (isSelected) {
                        bg = '#eff6ff';
                        border = '#2563eb';
                      }

                      return (
                        <label
                          key={oIdx}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '0.5rem',
                            padding: '0.45rem 0.65rem',
                            borderRadius: '6px',
                            backgroundColor: bg,
                            border: `1px solid ${border}`,
                            cursor: quizSubmitted ? 'default' : 'pointer',
                            fontSize: '0.86rem',
                          }}
                        >
                          <input
                            type="radio"
                            name={`quiz-${qIdx}`}
                            checked={isSelected}
                            disabled={quizSubmitted}
                            onChange={() => setAnswers((prev) => ({ ...prev, [qIdx]: oIdx }))}
                          />
                          <span>{opt}</span>
                        </label>
                      );
                    })}
                  </div>

                  {quizSubmitted && (
                    <div style={{
                      marginTop: '0.6rem',
                      padding: '0.5rem 0.7rem',
                      borderRadius: '6px',
                      backgroundColor: '#ffffff',
                      border: '1px solid #e2e8f0',
                      fontSize: '0.82rem',
                      color: '#334155',
                    }}>
                      <strong>解析：</strong>{q.explanation}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div style={{ display: 'flex', gap: '0.6rem', marginTop: '1rem' }}>
            {!quizSubmitted ? (
              <button
                type="button"
                className="primary"
                onClick={() => setQuizSubmitted(true)}
                disabled={Object.keys(answers).length === 0}
              >
                批改並查看解析
              </button>
            ) : (
              <button
                type="button"
                className="secondary"
                onClick={() => { setQuizSubmitted(false); setAnswers({}); }}
              >
                重新作答
              </button>
            )}
          </div>
        </div>
      )}

      {/* 學習筆記檢視與歷史清單 */}
      {(activeNote || savedNotes.length > 0) && (
        <div className="card">
          <h4 style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--primary)', marginBottom: '0.75rem' }}>
            📚 學習筆記庫 ({savedNotes.length})
          </h4>

          {savedNotes.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', marginBottom: '1rem' }}>
              {savedNotes.map((n) => (
                <div
                  key={n.id}
                  onClick={() => setActiveNote(n)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.4rem',
                    padding: '0.35rem 0.65rem',
                    borderRadius: '6px',
                    fontSize: '0.8rem',
                    cursor: 'pointer',
                    backgroundColor: activeNote?.id === n.id ? '#eff6ff' : '#f8fafc',
                    border: activeNote?.id === n.id ? '1px solid #93c5fd' : '1px solid var(--border-color)',
                    fontWeight: activeNote?.id === n.id ? 600 : 400,
                  }}
                >
                  <span>{n.title}</span>
                  <button
                    type="button"
                    onClick={(e) => handleDeleteNote(n.id, e)}
                    style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', padding: 0, fontSize: '0.75rem' }}
                    title="刪除筆記"
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}

          {activeNote && (
            <div style={{
              padding: '1rem 1.25rem',
              backgroundColor: '#f8fafc',
              borderRadius: 'var(--radius)',
              border: '1px solid var(--border-color)',
            }}>
              <div style={{ fontSize: '1rem', fontWeight: 700, marginBottom: '0.75rem', color: 'var(--text-main)' }}>
                {activeNote.title}
              </div>
              <MarkdownRenderer content={activeNote.content} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
