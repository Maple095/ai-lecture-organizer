import React, { useState, useEffect } from 'react';
import MarkdownRenderer from './MarkdownRenderer';
import InteractiveQuizCard from './InteractiveQuizCard';
import InteractiveFlashcard from './InteractiveFlashcard';
import RightPreviewDrawer from './RightPreviewDrawer';
import { ImportToNotebookModal } from './NotebookWorkspace';
import { readStoredAiSettings } from './AiSettingsModal';
import { apiFetch } from '../utils/api';

export default function StudyToolsPanel({ courses = [] }) {
  const [scopeType, setScopeType] = useState('all'); // 'all' | 'course' | 'document'
  const [selectedCourseId, setSelectedCourseId] = useState('');
  const [selectedDocumentId, setSelectedDocumentId] = useState('');
  const [documents, setDocuments] = useState([]);
  const [topic, setTopic] = useState('');

  const [loadingMode, setLoadingMode] = useState(''); // '' | 'notes' | 'quiz'
  const [error, setError] = useState('');

  // 學習筆記狀態與預覽抽屜狀態
  const [activeNote, setActiveNote] = useState(null);
  const [savedNotes, setSavedNotes] = useState([]);
  const [previewState, setPreviewState] = useState(null);
  const [importNoteContent, setImportNoteContent] = useState('');

  // 5 題隨堂測驗與記憶卡狀態
  const [quizQuestions, setQuizQuestions] = useState([]);
  const [flashcards, setFlashcards] = useState([]);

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

    const aiSettings = readStoredAiSettings();
    if (aiSettings.apiKey) {
      payload.apiKey = aiSettings.apiKey;
      if (aiSettings.baseUrl) payload.baseUrl = aiSettings.baseUrl;
      if (aiSettings.model) payload.model = aiSettings.model;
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
      const rawNote = json.data.note || {};
      const noteWithSources = {
        ...rawNote,
        sources: Array.isArray(rawNote.sources) && rawNote.sources.length > 0
          ? rawNote.sources
          : (json.data.citations || []),
      };
      setActiveNote(noteWithSources);
      setSavedNotes((prev) => [noteWithSources, ...prev]);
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

  async function handleGenerateFlashcards() {
    if (loadingMode) return;
    setError('');
    try {
      setLoadingMode('flashcards');
      const res = await apiFetch('/api/chat/flashcards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...buildRequestPayload(), count: 8 }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || '生成翻面記憶卡失敗');
      }
      setFlashcards(json.data.flashcards || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoadingMode('');
    }
  }

  const currentScopeLabel = scopeType === 'course'
    ? (courses.find((c) => c.id === selectedCourseId)?.name || '課程練習')
    : scopeType === 'document'
      ? (documents.find((d) => d.id === selectedDocumentId)?.original_filename || '講義練習')
      : '全部講義';

  function handleNoteCitationClick(citationNum, sourcesList, matchedSource) {
    const resolvedSource = matchedSource
      || (Array.isArray(sourcesList)
        ? (sourcesList.find((s) => s.citationIndex === citationNum) || sourcesList[citationNum - 1])
        : null)
      || (Array.isArray(activeNote?.sources)
        ? (activeNote.sources.find((s) => s.citationIndex === citationNum) || activeNote.sources[citationNum - 1])
        : null);

    if (resolvedSource && resolvedSource.documentId) {
      const docMeta = documents.find((d) => d.id === resolvedSource.documentId);
      setPreviewState({
        documentId: resolvedSource.documentId,
        filename: resolvedSource.filename || resolvedSource.title || docMeta?.original_filename || '講義原文',
        fileExtension: resolvedSource.fileExtension || docMeta?.file_extension,
        pageNumber: resolvedSource.pageNumber ?? resolvedSource.sourceLocation?.pageNumber ?? null,
        snippet: resolvedSource.snippet || resolvedSource.content || '',
        sourceLocation: resolvedSource.sourceLocation,
        mimeType: docMeta?.mime_type,
        startSeconds: resolvedSource.sourceLocation?.startSeconds ?? 0,
        courseId: activeNote?.course_id || (scopeType === 'course' ? selectedCourseId : null),
      });
      return;
    }

    // 兜底保險：舊筆記無 sources 時，從筆記綁定講義、當前篩選範圍或單一講義中自動匹配
    let fallbackDoc = null;
    if (activeNote?.document_id) {
      fallbackDoc = documents.find((d) => d.id === activeNote.document_id);
    } else if (scopeType === 'document' && selectedDocumentId) {
      fallbackDoc = documents.find((d) => d.id === selectedDocumentId);
    } else if (scopeType === 'course' && selectedCourseId) {
      const courseDocs = documents.filter((d) => d.course_id === selectedCourseId);
      if (courseDocs.length >= 1) fallbackDoc = courseDocs[0];
    } else if (activeNote?.course_id) {
      const noteCourseDocs = documents.filter((d) => d.course_id === activeNote.course_id);
      if (noteCourseDocs.length >= 1) fallbackDoc = noteCourseDocs[0];
    } else if (documents.length === 1) {
      fallbackDoc = documents[0];
    }

    if (fallbackDoc) {
      setPreviewState({
        documentId: fallbackDoc.id,
        filename: fallbackDoc.original_filename,
        fileExtension: fallbackDoc.file_extension,
        mimeType: fallbackDoc.mime_type,
        courseId: fallbackDoc.course_id || null,
      });
    }
  }

  return (
    <div style={{ display: 'flex', flex: 1, minHeight: 'calc(100vh - 61px)', width: '100%', alignItems: 'stretch' }}>
      <div style={{ flex: 1, minWidth: 0, overflowY: 'auto', padding: '1.5rem 1rem' }}>
        <div style={{ maxWidth: '920px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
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
              backgroundColor: 'var(--bg-input)',
              color: 'var(--text-main)',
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
                backgroundColor: 'var(--bg-input)',
              color: 'var(--text-main)',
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
                backgroundColor: 'var(--bg-input)',
              color: 'var(--text-main)',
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
            backgroundColor: 'var(--danger-bg)',
            border: '1px solid var(--danger)',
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
          <button
            type="button"
            className="secondary"
            disabled={Boolean(loadingMode)}
            onClick={handleGenerateFlashcards}
            style={{ fontSize: '0.875rem', padding: '0.5rem 1rem', borderColor: 'var(--primary-border)', color: 'var(--primary)' }}
          >
            {loadingMode === 'flashcards' ? '⏳ 製作記憶卡中...' : '🃏 生成翻面記憶卡'}
          </button>
        </div>
      </div>

      {/* 互動式翻面記憶卡 */}
      {flashcards.length > 0 && (
        <InteractiveFlashcard flashcards={flashcards} />
      )}

      {/* 互動式 5 題隨堂測驗與錯題本 */}
      <InteractiveQuizCard questions={quizQuestions} scopeLabel={currentScopeLabel} />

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
                    backgroundColor: activeNote?.id === n.id ? 'var(--primary-light)' : 'var(--surface-muted)',
                    border: activeNote?.id === n.id ? '1px solid var(--primary-border)' : '1px solid var(--border-color)',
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
              backgroundColor: 'var(--surface-muted)',
              borderRadius: 'var(--radius)',
              border: '1px solid var(--border-color)',
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem', flexWrap: 'wrap' }}>
                <div style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--text-main)' }}>
                  {activeNote.title}
                </div>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setImportNoteContent(activeNote.content)}
                  style={{ fontSize: '0.76rem', padding: '0.28rem 0.65rem', color: 'var(--primary)', borderColor: 'var(--primary-border)' }}
                >
                  📥 匯入筆記本
                </button>
              </div>
              <MarkdownRenderer
                content={activeNote.content}
                sources={activeNote.sources || []}
                onCitationClick={handleNoteCitationClick}
              />
            </div>
          )}
        </div>
      )}
        </div>
      </div>

      {previewState && (
        <div style={{ position: 'sticky', top: '61px', height: 'calc(100vh - 61px)', flexShrink: 0 }}>
          <RightPreviewDrawer
            previewState={previewState}
            onClose={() => setPreviewState(null)}
          />
        </div>
      )}

      <ImportToNotebookModal
        isOpen={Boolean(importNoteContent)}
        onClose={() => setImportNoteContent('')}
        contentToImport={importNoteContent}
        courses={courses}
      />
    </div>
  );
}
