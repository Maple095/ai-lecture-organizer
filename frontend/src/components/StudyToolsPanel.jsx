import React, { useState, useEffect, useRef } from 'react';
import MarkdownRenderer from './MarkdownRenderer';
import InteractiveQuizCard from './InteractiveQuizCard';
import InteractiveFlashcard from './InteractiveFlashcard';
import RightPreviewDrawer from './RightPreviewDrawer';
import { ImportToNotebookModal } from './NotebookWorkspace';
import { readStoredAiSettings } from './AiSettingsModal';
import { apiFetch, safeParseJsonResponse } from '../utils/api';
import { exportElementToPdfBlob } from '../utils/notePdfGenerator';

export default function StudyToolsPanel({ courses = [], onDocumentsChanged, onOpenNotebook }) {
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
  const [pdfDraftNote, setPdfDraftNote] = useState(null);
  const [noteSyncBanner, setNoteSyncBanner] = useState(null); // { notebookId, pdfUrl, pdfFilename, pageCount }
  const pdfPrintRef = useRef(null);

  // 5 題隨堂測驗與記憶卡持久化狀態
  const [savedQuizzes, setSavedQuizzes] = useState([]);
  const [activeQuiz, setActiveQuiz] = useState(null);
  const [savedDecks, setSavedDecks] = useState([]);
  const [activeDeck, setActiveDeck] = useState(null);

  useEffect(() => {
    async function loadInitial() {
      try {
        const [docRes, notesRes, quizzesRes, decksRes] = await Promise.all([
          apiFetch('/api/documents?page=1&limit=100'),
          apiFetch('/api/chat/study-notes'),
          apiFetch('/api/chat/saved-quizzes'),
          apiFetch('/api/chat/saved-flashcards'),
        ]);
        if (docRes.ok) {
          const dj = await safeParseJsonResponse(docRes);
          if (dj.success) setDocuments(dj.data?.items || []);
        }
        if (notesRes.ok) {
          const nj = await safeParseJsonResponse(notesRes);
          if (nj.success) setSavedNotes(nj.data?.items || []);
        }
        if (quizzesRes.ok) {
          const qj = await safeParseJsonResponse(quizzesRes);
          const qItems = qj.data?.items || [];
          setSavedQuizzes(qItems);
          if (qItems.length > 0) setActiveQuiz(qItems[0]);
        }
        if (decksRes.ok) {
          const fj = await safeParseJsonResponse(decksRes);
          const fItems = fj.data?.items || [];
          setSavedDecks(fItems);
          if (fItems.length > 0) setActiveDeck(fItems[0]);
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
    setNoteSyncBanner(null);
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

      // 渲染至隱藏 A4 容器並轉為多頁 PDF，同步上傳文件庫與匯入手寫筆記本
      setPdfDraftNote(noteWithSources);
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 320)));

      if (pdfPrintRef.current) {
        const effectiveCourseId = scopeType === 'course'
          ? (selectedCourseId || null)
          : scopeType === 'document'
            ? (documents.find((d) => d.id === selectedDocumentId)?.course_id || null)
            : null;
        const courseLabel = effectiveCourseId
          ? (courses.find((c) => c.id === effectiveCourseId)?.name || '課程')
          : '全部講義';
        const dateStr = new Date().toISOString().slice(0, 10);
        const safeCourse = courseLabel.replace(/[\\/:*?"<>|]/g, '_');
        const pdfFilename = `${(noteWithSources.title || `AI學習筆記_${safeCourse}_${dateStr}`).replace(/[\\/:*?"<>|]/g, '_')}.pdf`;

        const { blob, pageCount } = await exportElementToPdfBlob(pdfPrintRef.current, pdfFilename);
        setNoteSyncBanner({
          pdfUrl: URL.createObjectURL(blob),
          pdfFilename,
          pageCount,
        });
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setPdfDraftNote(null);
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
      const json = await safeParseJsonResponse(res);
      if (!json.success) {
        throw new Error(json.error?.message || '生成隨堂測驗失敗');
      }
      const questions = json.data?.questions || [];
      const title = `${topic.trim() || currentScopeLabel} - 隨堂測驗`;
      const effectiveCourseId = scopeType === 'course' ? (selectedCourseId || null) : null;
      const saveRes = await apiFetch('/api/chat/saved-quizzes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courseId: effectiveCourseId, title, questions }),
      });
      const saveJson = await safeParseJsonResponse(saveRes);
      const savedQuiz = saveJson.data || { id: `local-q-${Date.now()}`, title, questions, last_score: null };
      setSavedQuizzes((prev) => [savedQuiz, ...prev]);
      setActiveQuiz(savedQuiz);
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
      const json = await safeParseJsonResponse(res);
      if (!json.success) {
        throw new Error(json.error?.message || '生成翻面記憶卡失敗');
      }
      const rawCards = json.data?.flashcards || [];
      const normalizedCards = rawCards.map((c, idx) => ({
        id: c.id || `fc_${Date.now()}_${idx}`,
        index: idx,
        front: c.front || '',
        back: c.back || '',
        mastered: false,
        sourceRef: c.sourceDoc ? `${c.sourceDoc}${c.pageNumber ? ` · p.${c.pageNumber}` : ''}` : '',
        sourceDoc: c.sourceDoc || '',
        pageNumber: c.pageNumber || null,
      }));
      const title = `${topic.trim() || currentScopeLabel} - 翻面記憶卡`;
      const effectiveCourseId = scopeType === 'course' ? (selectedCourseId || null) : null;
      const saveRes = await apiFetch('/api/chat/saved-flashcards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          courseId: effectiveCourseId,
          title,
          sourceType: 'generated',
          cards: normalizedCards,
        }),
      });
      const saveJson = await safeParseJsonResponse(saveRes);
      const savedDeck = saveJson.data || {
        id: `local-d-${Date.now()}`,
        title,
        source_type: 'generated',
        cards: normalizedCards,
      };
      setSavedDecks((prev) => [savedDeck, ...prev]);
      setActiveDeck(savedDeck);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoadingMode('');
    }
  }

  async function handleRecordQuizScore(score, userAnswers) {
    if (!activeQuiz?.id || String(activeQuiz.id).startsWith('local-')) return;
    try {
      const res = await apiFetch(`/api/chat/saved-quizzes/${activeQuiz.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lastScore: score, userAnswers }),
      });
      const json = await safeParseJsonResponse(res);
      if (json.success && json.data) {
        setActiveQuiz(json.data);
        setSavedQuizzes((prev) => prev.map((q) => (q.id === json.data.id ? json.data : q)));
      }
    } catch {
      // ignore score sync error
    }
  }

  async function handleCreateWrongFlashcards(wrongItems = []) {
    if (!Array.isArray(wrongItems) || wrongItems.length === 0) return;
    setError('');
    try {
      const cards = wrongItems.map((w, idx) => {
        const correctOpt = Array.isArray(w.options) ? (w.options[w.correctIndex] || '') : '';
        return {
          id: `wrong_${Date.now()}_${idx}`,
          index: idx,
          front: w.question || '錯題概念',
          back: `正確答案：${correctOpt}${w.explanation ? `\n\n解析：${w.explanation}` : ''}`,
          mastered: false,
          sourceRef: w.category || '錯題複習',
        };
      });
      const title = `🔥 錯題複習記憶卡 - ${activeQuiz?.title || currentScopeLabel}`;
      const effectiveCourseId = activeQuiz?.course_id || (scopeType === 'course' ? (selectedCourseId || null) : null);
      const res = await apiFetch('/api/chat/saved-flashcards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          courseId: effectiveCourseId,
          title,
          sourceType: 'wrong_answer',
          cards,
        }),
      });
      const json = await safeParseJsonResponse(res);
      if (json.success && json.data) {
        setSavedDecks((prev) => [json.data, ...prev]);
        setActiveDeck(json.data);
      }
    } catch (err) {
      setError(`建立錯題記憶卡失敗：${err.message}`);
    }
  }

  async function handleMasteredChange(updatedCards) {
    if (!activeDeck?.id) return;
    setActiveDeck((prev) => (prev ? { ...prev, cards: updatedCards } : prev));
    setSavedDecks((prev) => prev.map((d) => (d.id === activeDeck.id ? { ...d, cards: updatedCards } : d)));
    if (String(activeDeck.id).startsWith('local-')) return;
    try {
      await apiFetch(`/api/chat/saved-flashcards/${activeDeck.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cards: updatedCards }),
      });
    } catch {
      // ignore mastered sync error
    }
  }

  async function handleDeleteQuiz(quizId, e) {
    e.stopPropagation();
    try {
      const res = await apiFetch(`/api/chat/saved-quizzes/${quizId}`, { method: 'DELETE' });
      if (res.ok) {
        setSavedQuizzes((prev) => {
          const next = prev.filter((q) => q.id !== quizId);
          if (activeQuiz?.id === quizId) setActiveQuiz(next[0] || null);
          return next;
        });
      }
    } catch {
      // ignore delete error
    }
  }

  async function handleDeleteDeck(deckId, e) {
    e.stopPropagation();
    try {
      const res = await apiFetch(`/api/chat/saved-flashcards/${deckId}`, { method: 'DELETE' });
      if (res.ok) {
        setSavedDecks((prev) => {
          const next = prev.filter((d) => d.id !== deckId);
          if (activeDeck?.id === deckId) setActiveDeck(next[0] || null);
          return next;
        });
      }
    } catch {
      // ignore delete error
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
          依據您的講義自動整理結構化重點筆記，或產生 5 題單選隨堂測驗即時檢驗學習成效。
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
            {loadingMode === 'notes' ? '⏳ 正在生成筆記與 PDF...' : '📝 一鍵生成學習筆記 (含 PDF)'}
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

        {noteSyncBanner && (
          <div style={{
            marginTop: '0.85rem',
            padding: '0.75rem 0.9rem',
            borderRadius: '8px',
            backgroundColor: 'var(--success-bg)',
            border: '1px solid var(--success)',
            color: 'var(--text-main)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '0.75rem',
            flexWrap: 'wrap',
          }}>
            <div style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--success)' }}>
              ✅ 已生成 {noteSyncBanner.pageCount} 頁學習筆記 PDF（{noteSyncBanner.pdfFilename}），並存入下方「📚 學習筆記庫」！
            </div>
            <div style={{ display: 'inline-flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              {noteSyncBanner.notebookId && onOpenNotebook && (
                <button
                  type="button"
                  className="primary"
                  onClick={() => onOpenNotebook(noteSyncBanner.notebookId)}
                  style={{ fontSize: '0.78rem', padding: '0.32rem 0.7rem' }}
                >
                  ✍️ 前往手寫筆記本批註
                </button>
              )}
              <a
                href={noteSyncBanner.pdfUrl}
                download={noteSyncBanner.pdfFilename}
                className="secondary"
                style={{
                  fontSize: '0.78rem',
                  padding: '0.32rem 0.7rem',
                  borderRadius: '6px',
                  border: '1px solid var(--border-color)',
                  backgroundColor: 'var(--surface-color)',
                  color: 'var(--text-main)',
                  textDecoration: 'none',
                  fontWeight: 600,
                }}
              >
                ⬇️ 下載 PDF 檔案
              </a>
            </div>
          </div>
        )}
      </div>

      {/* 已儲存記憶卡組切換與互動式翻面記憶卡 */}
      {savedDecks.length > 0 && (
        <div className="card">
          <h4 style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--primary)', marginBottom: '0.6rem' }}>
            🃏 翻面記憶卡庫 ({savedDecks.length})
          </h4>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', marginBottom: activeDeck ? '0.85rem' : 0 }}>
            {savedDecks.map((d) => {
              const cardsArr = Array.isArray(d.cards) ? d.cards : [];
              const masteredCnt = cardsArr.filter((c) => c?.mastered).length;
              return (
                <div
                  key={d.id}
                  onClick={() => setActiveDeck(d)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.4rem',
                    padding: '0.35rem 0.65rem',
                    borderRadius: '6px',
                    fontSize: '0.8rem',
                    cursor: 'pointer',
                    backgroundColor: activeDeck?.id === d.id ? 'var(--primary-light)' : 'var(--surface-muted)',
                    border: activeDeck?.id === d.id ? '1px solid var(--primary-border)' : '1px solid var(--border-color)',
                    fontWeight: activeDeck?.id === d.id ? 600 : 400,
                  }}
                >
                  <span>{d.title}</span>
                  <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                    ({masteredCnt}/{cardsArr.length})
                  </span>
                  <button
                    type="button"
                    onClick={(e) => handleDeleteDeck(d.id, e)}
                    style={{ border: 'none', background: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 0, fontSize: '0.8rem' }}
                    title="刪除此記憶卡組"
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>
          {activeDeck && Array.isArray(activeDeck.cards) && activeDeck.cards.length > 0 && (
            <InteractiveFlashcard
              flashcards={activeDeck.cards}
              deckId={activeDeck.id}
              deckTitle={activeDeck.title}
              onMasteredChange={handleMasteredChange}
            />
          )}
        </div>
      )}

      {/* 已儲存隨堂測驗切換與互動式測驗區 */}
      {(savedQuizzes.length > 0 || activeQuiz) && (
        <div className="card">
          <h4 style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--primary)', marginBottom: '0.6rem' }}>
            🎯 隨堂測驗紀錄 ({savedQuizzes.length})
          </h4>
          {savedQuizzes.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', marginBottom: '0.5rem' }}>
              {savedQuizzes.map((q) => (
                <div
                  key={q.id}
                  onClick={() => setActiveQuiz(q)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.4rem',
                    padding: '0.35rem 0.65rem',
                    borderRadius: '6px',
                    fontSize: '0.8rem',
                    cursor: 'pointer',
                    backgroundColor: activeQuiz?.id === q.id ? 'var(--primary-light)' : 'var(--surface-muted)',
                    border: activeQuiz?.id === q.id ? '1px solid var(--primary-border)' : '1px solid var(--border-color)',
                    fontWeight: activeQuiz?.id === q.id ? 600 : 400,
                  }}
                >
                  <span>{q.title}</span>
                  {q.last_score !== null && q.last_score !== undefined && (
                    <span style={{ fontSize: '0.7rem', color: 'var(--success)', fontWeight: 600 }}>
                      ({q.last_score}/{Array.isArray(q.questions) ? q.questions.length : 5})
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={(e) => handleDeleteQuiz(q.id, e)}
                    style={{ border: 'none', background: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 0, fontSize: '0.8rem' }}
                    title="刪除此測驗紀錄"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
          <InteractiveQuizCard
            questions={activeQuiz?.questions || []}
            quizId={activeQuiz?.id || null}
            isFinalized={Boolean(activeQuiz?.is_finalized || (activeQuiz?.last_score !== null && activeQuiz?.last_score !== undefined))}
            savedAnswers={activeQuiz?.user_answers || null}
            savedScore={activeQuiz?.last_score ?? null}
            scopeLabel={activeQuiz?.title || currentScopeLabel}
            onScoreRecorded={handleRecordQuizScore}
            onCreateWrongFlashcards={handleCreateWrongFlashcards}
          />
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

      {/* 隱藏的 A4 PDF 排版容器，供 html2canvas + jspdf 轉換繁體中文與 KaTeX 公式 */}
      {pdfDraftNote && (
        <div
          ref={pdfPrintRef}
          className="pdf-export-sheet"
          style={{
            position: 'fixed',
            left: '-9999px',
            top: 0,
            width: '794px',
            backgroundColor: '#ffffff',
            color: '#1e293b',
            padding: '32px 44px',
            fontFamily: 'system-ui, -apple-system, "Noto Sans TC", sans-serif',
            lineHeight: 1.6,
            zIndex: -1,
          }}
        >
          <div style={{ borderBottom: '2px solid #3730a3', paddingBottom: '10px', marginBottom: '14px' }}>
            <div style={{ fontSize: '19px', fontWeight: 700, color: '#0f172a' }}>
              {pdfDraftNote.title}
            </div>
            <div style={{ fontSize: '11.5px', color: '#64748b', marginTop: '3px' }}>
              生成日期：{new Date().toLocaleDateString('zh-TW')} · 範圍：{currentScopeLabel}
            </div>
          </div>
          <MarkdownRenderer content={pdfDraftNote.content} printMode />
        </div>
      )}
    </div>
  );
}
