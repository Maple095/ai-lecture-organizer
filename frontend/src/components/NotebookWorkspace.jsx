import React, { useState, useEffect, useRef, useCallback } from 'react';
import { apiFetch, safeParseJsonResponse } from '../utils/api';
import { exportElementToPdfBlob } from '../utils/notePdfGenerator';
import MarkdownRenderer from './MarkdownRenderer';
import GoodNotesCanvas from './GoodNotesCanvas';
import ImportLectureModal from './ImportLectureModal';

const COVER_COLORS = ['#2563eb', '#7c3aed', '#059669', '#d97706', '#e11d48', '#334155'];

const PEN_COLORS = [
  { label: '黑／深藍', value: '#1e293b' },
  { label: '紅筆', value: '#ef4444' },
  { label: '綠筆', value: '#10b981' },
  { label: '黃螢光', value: '#facc15' },
  { label: '粉螢光', value: '#f472b6' },
  { label: '紫螢光', value: '#a855f7' },
];

const PEN_WIDTHS = [
  { label: '細', value: 1.5 },
  { label: '中', value: 2.8 },
  { label: '粗', value: 5 },
];

const PAPER_TEMPLATES = [
  { value: 'blank', label: '空白 (Blank)' },
  { value: 'lined', label: '橫線 (Lined)' },
  { value: 'grid', label: '方格 (Grid)' },
  { value: 'dotted', label: '點陣 (Dotted)' },
  { value: 'cornell', label: '康乃爾筆記 (Cornell)' },
];

/**
 * 供「AI 問答」與「筆記與測驗」一鍵匯入重點至手寫筆記本的共用選擇彈窗
 */
export function ImportToNotebookModal({ isOpen, onClose, contentToImport = '', courses = [], onImported }) {
  const [notebooks, setNotebooks] = useState([]);
  const [selectedNotebookId, setSelectedNotebookId] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const pdfContainerRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return;
    setError('');
    setNewTitle('');
    async function load() {
      try {
        setLoading(true);
        const res = await apiFetch('/api/notebooks');
        const json = await safeParseJsonResponse(res);
        if (json.success) {
          const items = json.data?.items || [];
          setNotebooks(items);
          setSelectedNotebookId(items[0]?.id || '__new__');
        }
      } catch (err) {
        setError(err.message);
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [isOpen]);

  if (!isOpen) return null;

  async function handleConfirm(e) {
    e.preventDefault();
    if (!contentToImport.trim()) return;
    try {
      setSubmitting(true);
      setError('');

      let targetNotebookId = selectedNotebookId;
      const resolvedTitle = newTitle.trim() || 'AI 重點手寫筆記本';

      if (!targetNotebookId || targetNotebookId === '__new__') {
        const createRes = await apiFetch('/api/notebooks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: resolvedTitle,
            courseId: courses[0]?.id || null,
            paperTemplate: 'blank',
          }),
        });
        const createJson = await safeParseJsonResponse(createRes);
        if (!createJson.success) {
          throw new Error(createJson.error?.message || '建立筆記本失敗');
        }
        targetNotebookId = createJson.data.id;
      }

      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 120)));
      if (!pdfContainerRef.current) {
        throw new Error('找不到 PDF 排版容器，請重試');
      }

      const dateStr = new Date().toISOString().slice(0, 10);
      const safeName = resolvedTitle.replace(/[\\/:*?"<>|]/g, '_');
      const pdfFilename = `${safeName}_${dateStr}.pdf`;
      const { blob, pageCount } = await exportElementToPdfBlob(pdfContainerRef.current, pdfFilename);

      const formData = new FormData();
      formData.append('file', new File([blob], pdfFilename, { type: 'application/pdf' }));
      if (courses[0]?.id) formData.append('courseId', courses[0].id);
      formData.append('docCategory', 'note');
      formData.append('tags', 'AI學習筆記');

      const uploadRes = await apiFetch('/api/notebooks/upload-background', {
        method: 'POST',
        body: formData,
      });
      const uploadJson = await safeParseJsonResponse(uploadRes);
      const uploadedDocId = uploadJson.data?.id || uploadJson.data?.document?.id;
      if (!uploadJson.success || !uploadedDocId) {
        throw new Error(uploadJson?.error?.message || '上傳筆記本底圖失敗');
      }

      const pageNumbers = Array.from({ length: Math.max(1, pageCount) }, (_, idx) => idx + 1);
      const importRes = await apiFetch(`/api/notebooks/${targetNotebookId}/import-document`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          documentId: uploadedDocId,
          pageNumbers,
          insertMode: 'pages',
        }),
      });
      const importJson = await safeParseJsonResponse(importRes);
      if (!importJson.success) {
        throw new Error(importJson.error?.message || '匯入多頁筆記至手寫筆記本失敗');
      }

      if (onImported) onImported(targetNotebookId, importJson.data?.createdPages?.[0]?.id || importJson.data?.pages?.[0]?.id);
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 23, 42, 0.55)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 120,
        padding: '1rem',
      }}
      onClick={onClose}
    >
      <div className="card" style={{ width: '100%', maxWidth: '460px' }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
          <h4 style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--primary)', margin: 0 }}>
            📥 匯入至 GoodNotes 手寫筆記本
          </h4>
          <button type="button" className="secondary" onClick={onClose} style={{ padding: '0.2rem 0.55rem' }}>✕</button>
        </div>

        {error && (
          <div style={{ fontSize: '0.8rem', color: 'var(--danger)', backgroundColor: 'var(--danger-bg)', padding: '0.5rem', borderRadius: '6px', marginBottom: '0.75rem' }}>
            {error}
          </div>
        )}

        <form onSubmit={handleConfirm} style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          <div>
            <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-muted)', marginBottom: '0.3rem' }}>
              選擇目標筆記本（將自動轉為純白底多頁 A4 PDF 底圖分頁匯入）
            </label>
            {loading ? (
              <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>載入筆記本清單中...</div>
            ) : (
              <select
                value={selectedNotebookId}
                onChange={(e) => setSelectedNotebookId(e.target.value)}
                style={{
                  width: '100%',
                  padding: '0.45rem 0.65rem',
                  borderRadius: '8px',
                  border: '1px solid var(--border-color)',
                  backgroundColor: 'var(--bg-input)',
                  color: 'var(--text-main)',
                  fontSize: '0.84rem',
                }}
              >
                {notebooks.map((nb) => (
                  <option key={nb.id} value={nb.id}>
                    📓 {nb.title}（{nb.page_count || 1} 頁）
                  </option>
                ))}
                <option value="__new__">＋ 建立新筆記本並匯入</option>
              </select>
            )}
          </div>

          {selectedNotebookId === '__new__' && (
            <div>
              <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-muted)', marginBottom: '0.3rem' }}>
                新筆記本名稱
              </label>
              <input
                type="text"
                placeholder="例如：資料庫期中考重點手寫筆記"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                style={{ width: '100%', padding: '0.45rem 0.65rem', fontSize: '0.84rem' }}
              />
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
            <button type="button" className="secondary" onClick={onClose}>取消</button>
            <button type="submit" className="primary" disabled={submitting}>
              {submitting ? '正在轉成多頁 A4 並匯入...' : '確認匯入筆記本'}
            </button>
          </div>
        </form>

        {/* 離屏白底列印專屬 A4 容器，供匯入時轉為多頁標準 PDF 底圖 */}
        <div
          ref={pdfContainerRef}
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
            pointerEvents: 'none',
          }}
        >
          <div style={{ borderBottom: '2px solid #3730a3', paddingBottom: '10px', marginBottom: '14px' }}>
            <div style={{ fontSize: '19px', fontWeight: 700, color: '#0f172a' }}>
              {newTitle.trim() || 'AI 重點學習筆記'}
            </div>
            <div style={{ fontSize: '11.5px', color: '#64748b', marginTop: '3px' }}>
              匯入日期：{new Date().toLocaleDateString('zh-TW')}
            </div>
          </div>
          <MarkdownRenderer content={contentToImport} printMode />
        </div>
      </div>
    </div>
  );
}

export default function NotebookWorkspace({ courses = [], initialNotebookId = null }) {
  const [notebooks, setNotebooks] = useState([]);
  const [filterCourseId, setFilterCourseId] = useState('all');
  const [selectedNotebookId, setSelectedNotebookId] = useState(initialNotebookId || null);
  const [pages, setPages] = useState([]);
  const [activePageId, setActivePageId] = useState(null);
  const [importLectureOpen, setImportLectureOpen] = useState(false);

  useEffect(() => {
    if (initialNotebookId) {
      setSelectedNotebookId(initialNotebookId);
    }
  }, [initialNotebookId]);

  // 新增筆記本表單狀態
  const [showNewForm, setShowNewForm] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newCourseId, setNewCourseId] = useState('');
  const [newCoverColor, setNewCoverColor] = useState('#2563eb');
  const [newTemplate, setNewTemplate] = useState('lined');

  // GoodNotes 工具列狀態
  const [activeTool, setActiveTool] = useState('pen'); // 'select' | 'pen' | 'highlighter' | 'eraser' | 'textbox'
  const [strokeColor, setStrokeColor] = useState('#1e293b');
  const [strokeWidth, setStrokeWidth] = useState(2.8);
  const [zoom, setZoom] = useState(1);
  const [paperDarkMode, setPaperDarkMode] = useState(false);
  const [saveStatus, setSaveStatus] = useState('saved'); // 'saved' | 'saving' | 'error'

  // Undo / Redo 歷史堆疊
  const [undoStack, setUndoStack] = useState([]);
  const [redoStack, setRedoStack] = useState([]);
  const saveTimerRef = useRef(null);
  const canvasScrollRef = useRef(null);
  const pageItemRefs = useRef({});

  useEffect(() => {
    if (activePageId && pageItemRefs.current[activePageId]) {
      pageItemRefs.current[activePageId].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [activePageId, pages]);

  // 鍵盤快捷鍵縮放 (Ctrl/Cmd + =/+/-/0)，焦點在輸入框或文字編輯時放行
  useEffect(() => {
    function handleKeyDown(e) {
      if (!(e.ctrlKey || e.metaKey)) return;
      const activeEl = document.activeElement;
      const tag = activeEl?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || activeEl?.isContentEditable) {
        return;
      }

      if (e.key === '=' || e.key === '+' || e.code === 'NumpadAdd' || e.code === 'Equal') {
        e.preventDefault();
        setZoom((z) => Math.min(2.5, Math.round((z + 0.15) * 100) / 100));
      } else if (e.key === '-' || e.key === '_' || e.code === 'NumpadSubtract' || e.code === 'Minus') {
        e.preventDefault();
        setZoom((z) => Math.max(0.5, Math.round((z - 0.15) * 100) / 100));
      } else if (e.key === '0' || e.code === 'Numpad0' || e.code === 'Digit0') {
        e.preventDefault();
        setZoom(1);
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // 滑鼠滾輪與觸控板雙指縮放 (Ctrl/Cmd + Wheel)，以 non-passive 攔截瀏覽器整頁縮放
  useEffect(() => {
    const el = canvasScrollRef.current;
    if (!el) return;

    function handleWheel(e) {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.1 : -0.1;
      setZoom((z) => Math.min(2.5, Math.max(0.5, Math.round((z + delta) * 100) / 100)));
    }

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, []);

  const loadNotebooks = useCallback(async () => {
    try {
      const qs = filterCourseId !== 'all' ? `?courseId=${encodeURIComponent(filterCourseId)}` : '';
      const res = await apiFetch(`/api/notebooks${qs}`);
      const json = await res.json();
      if (res.ok && json.success) {
        const items = json.data?.items || [];
        setNotebooks(items);
        if (items.length > 0 && (!selectedNotebookId || !items.some((n) => n.id === selectedNotebookId))) {
          setSelectedNotebookId(items[0].id);
        } else if (items.length === 0) {
          setSelectedNotebookId(null);
          setPages([]);
          setActivePageId(null);
        }
      }
    } catch {
      // ignore load error
    }
  }, [filterCourseId, selectedNotebookId]);

  useEffect(() => {
    loadNotebooks();
  }, [loadNotebooks]);

  const loadPages = useCallback(async (notebookId) => {
    if (!notebookId) {
      setPages([]);
      setActivePageId(null);
      return;
    }
    try {
      const res = await apiFetch(`/api/notebooks/${notebookId}/pages`);
      const json = await res.json();
      if (res.ok && json.success) {
        const list = json.data?.pages || [];
        setPages(list);
        setActivePageId((prev) => (list.some((p) => p.id === prev) ? prev : (list[0]?.id || null)));
        setUndoStack([]);
        setRedoStack([]);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadPages(selectedNotebookId);
  }, [selectedNotebookId, loadPages]);

  const activePage = pages.find((p) => p.id === activePageId) || null;

  function scheduleSavePage(pageToSave) {
    if (!pageToSave) return;
    setSaveStatus('saving');
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(async () => {
      try {
        const res = await apiFetch(`/api/notebooks/pages/${pageToSave.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            paperTemplate: pageToSave.paper_template,
            strokesJson: pageToSave.strokes_json || [],
            textBlocksJson: pageToSave.text_blocks_json || [],
            backgroundDocId: pageToSave.background_doc_id || null,
            backgroundPageNumber: pageToSave.background_page_number || null,
            backgroundImageUrl: pageToSave.background_image_url || null,
          }),
        });
        setSaveStatus(res.ok ? 'saved' : 'error');
      } catch {
        setSaveStatus('error');
      }
    }, 650);
  }

  function updateActivePageState(updater, pushHistory = true) {
    if (!activePage) return;
    if (pushHistory) {
      setUndoStack((prev) => [
        ...prev.slice(-25),
        {
          strokes_json: activePage.strokes_json || [],
          text_blocks_json: activePage.text_blocks_json || [],
        },
      ]);
      setRedoStack([]);
    }

    const updatedPage = updater(activePage);
    setPages((prev) => prev.map((p) => (p.id === activePage.id ? updatedPage : p)));
    scheduleSavePage(updatedPage);
  }

  function handleUndo() {
    if (!activePage || undoStack.length === 0) return;
    const prevSnapshot = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) => [
      ...prev,
      {
        strokes_json: activePage.strokes_json || [],
        text_blocks_json: activePage.text_blocks_json || [],
      },
    ]);
    const updated = {
      ...activePage,
      strokes_json: prevSnapshot.strokes_json,
      text_blocks_json: prevSnapshot.text_blocks_json,
    };
    setPages((prev) => prev.map((p) => (p.id === activePage.id ? updated : p)));
    scheduleSavePage(updated);
  }

  function handleRedo() {
    if (!activePage || redoStack.length === 0) return;
    const nextSnapshot = redoStack[redoStack.length - 1];
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) => [
      ...prev,
      {
        strokes_json: activePage.strokes_json || [],
        text_blocks_json: activePage.text_blocks_json || [],
      },
    ]);
    const updated = {
      ...activePage,
      strokes_json: nextSnapshot.strokes_json,
      text_blocks_json: nextSnapshot.text_blocks_json,
    };
    setPages((prev) => prev.map((p) => (p.id === activePage.id ? updated : p)));
    scheduleSavePage(updated);
  }

  async function handleCreateNotebook(e) {
    e.preventDefault();
    if (!newTitle.trim()) return;
    try {
      const res = await apiFetch('/api/notebooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: newTitle.trim(),
          courseId: newCourseId || null,
          coverColor: newCoverColor,
          paperTemplate: newTemplate,
        }),
      });
      const json = await res.json();
      if (res.ok && json.success) {
        setShowNewForm(false);
        setNewTitle('');
        await loadNotebooks();
        setSelectedNotebookId(json.data.id);
      }
    } catch {
      // ignore
    }
  }

  async function handleDeleteNotebook(nbId, e) {
    e.stopPropagation();
    if (!window.confirm('確定要刪除此筆記本與所有頁面嗎？')) return;
    try {
      const res = await apiFetch(`/api/notebooks/${nbId}`, { method: 'DELETE' });
      if (res.ok) {
        await loadNotebooks();
      }
    } catch {
      // ignore
    }
  }

  async function handleAddPage() {
    if (!selectedNotebookId) return;
    try {
      const res = await apiFetch(`/api/notebooks/${selectedNotebookId}/pages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paperTemplate: activePage?.paper_template || 'lined' }),
      });
      const json = await res.json();
      if (res.ok && json.success) {
        setPages((prev) => [...prev, json.data]);
        setActivePageId(json.data.id);
        setUndoStack([]);
        setRedoStack([]);
      }
    } catch {
      // ignore
    }
  }

  async function handleDeletePage(pageId, e) {
    e.stopPropagation();
    if (pages.length <= 1) return;
    try {
      const res = await apiFetch(`/api/notebooks/pages/${pageId}`, { method: 'DELETE' });
      if (res.ok) {
        const remaining = pages.filter((p) => p.id !== pageId);
        setPages(remaining);
        if (activePageId === pageId) {
          setActivePageId(remaining[0]?.id || null);
        }
      }
    } catch {
      // ignore
    }
  }

  const toolBtnStyle = (active) => ({
    padding: '0.32rem 0.6rem',
    borderRadius: '8px',
    fontSize: '0.76rem',
    fontWeight: active ? 700 : 500,
    backgroundColor: active ? 'var(--primary-light)' : 'var(--surface-muted)',
    color: active ? 'var(--primary)' : 'var(--text-main)',
    border: active ? '1px solid var(--primary-border)' : '1px solid var(--border-color)',
    cursor: 'pointer',
  });

  return (
    <div style={{ display: 'flex', flex: 1, minHeight: 'calc(100vh - 61px)', overflow: 'hidden', backgroundColor: 'var(--bg-color)' }}>
      {/* 左側邊欄：筆記本書架 & 多頁縮圖 */}
      <aside style={{
        width: '270px',
        flexShrink: 0,
        backgroundColor: 'var(--surface-color)',
        borderRight: '1px solid var(--border-color)',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}>
        <div style={{ padding: '0.85rem', borderBottom: '1px solid var(--border-color)', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '0.88rem', fontWeight: 700, color: 'var(--text-main)' }}>
              📚 我的筆記本書架
            </span>
            <button
              type="button"
              className="primary"
              onClick={() => setShowNewForm((v) => !v)}
              style={{ fontSize: '0.73rem', padding: '0.25rem 0.55rem' }}
            >
              ＋ 新增筆記本
            </button>
          </div>

          <select
            value={filterCourseId}
            onChange={(e) => setFilterCourseId(e.target.value)}
            style={{
              width: '100%',
              padding: '0.35rem 0.5rem',
              borderRadius: '6px',
              border: '1px solid var(--border-color)',
              backgroundColor: 'var(--bg-input)',
              color: 'var(--text-main)',
              fontSize: '0.78rem',
            }}
          >
            <option value="all">全部課程筆記本</option>
            <option value="uncategorized">未分類</option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>

          {showNewForm && (
            <form onSubmit={handleCreateNotebook} style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '0.45rem',
              padding: '0.6rem',
              borderRadius: '8px',
              backgroundColor: 'var(--surface-muted)',
              border: '1px solid var(--border-color)',
            }}>
              <input
                type="text"
                placeholder="筆記本名稱..."
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                required
                style={{ padding: '0.35rem 0.5rem', fontSize: '0.78rem' }}
              />
              <select
                value={newCourseId}
                onChange={(e) => setNewCourseId(e.target.value)}
                style={{ padding: '0.32rem 0.5rem', fontSize: '0.76rem', backgroundColor: 'var(--bg-input)', color: 'var(--text-main)', border: '1px solid var(--border-color)', borderRadius: '6px' }}
              >
                <option value="">不指定課程</option>
                {courses.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
              <select
                value={newTemplate}
                onChange={(e) => setNewTemplate(e.target.value)}
                style={{ padding: '0.32rem 0.5rem', fontSize: '0.76rem', backgroundColor: 'var(--bg-input)', color: 'var(--text-main)', border: '1px solid var(--border-color)', borderRadius: '6px' }}
              >
                {PAPER_TEMPLATES.map((t) => (
                  <option key={t.value} value={t.value}>{t.label}</option>
                ))}
              </select>
              <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
                <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>封面：</span>
                {COVER_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setNewCoverColor(c)}
                    style={{
                      width: '18px',
                      height: '18px',
                      borderRadius: '50%',
                      backgroundColor: c,
                      border: newCoverColor === c ? '2px solid var(--text-main)' : '1px solid transparent',
                      cursor: 'pointer',
                    }}
                  />
                ))}
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.35rem' }}>
                <button type="button" className="secondary" onClick={() => setShowNewForm(false)} style={{ fontSize: '0.72rem', padding: '0.2rem 0.5rem' }}>取消</button>
                <button type="submit" className="primary" style={{ fontSize: '0.72rem', padding: '0.2rem 0.55rem' }}>建立</button>
              </div>
            </form>
          )}
        </div>

        {/* 筆記本清單 */}
        <div style={{ flex: '0 0 auto', maxHeight: '220px', overflowY: 'auto', padding: '0.5rem', borderBottom: '1px solid var(--border-color)' }}>
          {notebooks.length === 0 ? (
            <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', textAlign: 'center', padding: '1rem 0.4rem' }}>
              尚無筆記本，點擊上方「＋ 新增筆記本」開始書寫
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
              {notebooks.map((nb) => {
                const isSelected = nb.id === selectedNotebookId;
                return (
                  <div
                    key={nb.id}
                    onClick={() => setSelectedNotebookId(nb.id)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '0.4rem',
                      padding: '0.45rem 0.55rem',
                      borderRadius: '8px',
                      cursor: 'pointer',
                      backgroundColor: isSelected ? 'var(--primary-light)' : 'transparent',
                      border: isSelected ? '1px solid var(--primary-border)' : '1px solid transparent',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', minWidth: 0 }}>
                      <span style={{
                        width: '10px',
                        height: '24px',
                        borderRadius: '3px',
                        backgroundColor: nb.cover_color || '#2563eb',
                        flexShrink: 0,
                      }} />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-main)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {nb.title}
                        </div>
                        <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                          {nb.course_name || '未分類'} · {nb.page_count || 1} 頁
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => handleDeleteNotebook(nb.id, e)}
                      style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: '0.75rem' }}
                      title="刪除筆記本"
                    >
                      ✕
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 頁面縮圖清單 */}
        {selectedNotebookId && (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <div style={{ padding: '0.6rem 0.85rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-muted)' }}>
                📄 頁面清單 ({pages.length})
              </span>
              <button
                type="button"
                className="secondary"
                onClick={handleAddPage}
                style={{ fontSize: '0.72rem', padding: '0.2rem 0.5rem' }}
              >
                ＋ 新增一頁
              </button>
            </div>
            <div style={{ flex: 1, overflowY: 'auto', padding: '0 0.65rem 0.75rem', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
              {pages.map((p, idx) => {
                const isActive = p.id === activePageId;
                return (
                  <div
                    key={p.id}
                    ref={(el) => {
                      if (el) pageItemRefs.current[p.id] = el;
                      else delete pageItemRefs.current[p.id];
                    }}
                    onClick={() => {
                      setActivePageId(p.id);
                      setUndoStack([]);
                      setRedoStack([]);
                    }}
                    style={{
                      padding: '0.5rem 0.65rem',
                      borderRadius: '8px',
                      cursor: 'pointer',
                      backgroundColor: isActive ? 'var(--primary-light)' : 'var(--surface-muted)',
                      border: isActive ? '1.5px solid var(--primary)' : '1px solid var(--border-color)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-main)' }}>
                        第 {idx + 1} 頁
                      </div>
                      <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                        {p.background_doc_id
                          ? `📄 底圖 p.${p.background_page_number || 1}`
                          : (PAPER_TEMPLATES.find((t) => t.value === p.paper_template)?.label || p.paper_template)}
                        {' · '}
                        {(p.strokes_json?.length || 0)} 筆跡 / {(p.text_blocks_json?.length || 0)} 文字框
                      </div>
                    </div>
                    {pages.length > 1 && (
                      <button
                        type="button"
                        onClick={(e) => handleDeletePage(p.id, e)}
                        style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: '0.75rem' }}
                        title="刪除此頁"
                      >
                        🗑️
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </aside>

      {/* 右側主畫布工作區 */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, overflow: 'hidden' }}>
        {/* 頂部 GoodNotes 工具列 */}
        <div style={{
          padding: '0.55rem 0.9rem',
          backgroundColor: 'var(--surface-color)',
          borderBottom: '1px solid var(--border-color)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.6rem',
          flexWrap: 'wrap',
        }}>
          {/* 工具切換 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap' }}>
            <button type="button" style={toolBtnStyle(activeTool === 'select')} onClick={() => setActiveTool('select')}>
              👆 選取／拖曳文字框
            </button>
            <button type="button" style={toolBtnStyle(activeTool === 'pen')} onClick={() => setActiveTool('pen')}>
              ✒️ 鋼筆
            </button>
            <button type="button" style={toolBtnStyle(activeTool === 'highlighter')} onClick={() => setActiveTool('highlighter')}>
              🖍️ 螢光筆
            </button>
            <button type="button" style={toolBtnStyle(activeTool === 'eraser')} onClick={() => setActiveTool('eraser')}>
              🧹 橡皮擦
            </button>
            <button type="button" style={toolBtnStyle(activeTool === 'textbox')} onClick={() => setActiveTool('textbox')}>
              🔤 新增文字方塊
            </button>
            <button
              type="button"
              disabled={!selectedNotebookId}
              onClick={() => setImportLectureOpen(true)}
              style={{
                ...toolBtnStyle(false),
                color: 'var(--primary)',
                borderColor: 'var(--primary-border)',
              }}
            >
              📄 匯入講義
            </button>
          </div>

          {/* 筆刷色票與粗細 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
            <div style={{ display: 'inline-flex', gap: '0.28rem', alignItems: 'center', padding: '0.2rem 0.4rem', borderRadius: '9999px', backgroundColor: 'var(--surface-muted)', border: '1px solid var(--border-color)' }}>
              {PEN_COLORS.map((c) => (
                <button
                  key={c.value}
                  type="button"
                  title={c.label}
                  onClick={() => setStrokeColor(c.value)}
                  style={{
                    width: '18px',
                    height: '18px',
                    borderRadius: '50%',
                    backgroundColor: c.value,
                    border: strokeColor === c.value ? '2px solid var(--primary)' : '1px solid rgba(148,163,184,0.6)',
                    cursor: 'pointer',
                  }}
                />
              ))}
            </div>

            <div style={{ display: 'inline-flex', gap: '0.2rem' }}>
              {PEN_WIDTHS.map((w) => (
                <button
                  key={w.value}
                  type="button"
                  onClick={() => setStrokeWidth(w.value)}
                  style={{
                    ...toolBtnStyle(strokeWidth === w.value),
                    padding: '0.25rem 0.45rem',
                    fontSize: '0.72rem',
                  }}
                >
                  {w.label}
                </button>
              ))}
            </div>
          </div>

          {/* 畫布操作、紙張模板與雲端狀態 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap' }}>
            <button type="button" className="secondary" onClick={handleUndo} disabled={undoStack.length === 0} style={{ fontSize: '0.73rem', padding: '0.26rem 0.5rem' }}>
              ↩️ 復原
            </button>
            <button type="button" className="secondary" onClick={handleRedo} disabled={redoStack.length === 0} style={{ fontSize: '0.73rem', padding: '0.26rem 0.5rem' }}>
              ↪️ 重做
            </button>
            <button
              type="button"
              className="secondary"
              disabled={!activePage}
              onClick={() => {
                if (activePage && window.confirm('確定要清空本頁所有手寫筆跡嗎？')) {
                  updateActivePageState((p) => ({ ...p, strokes_json: [] }));
                }
              }}
              style={{ fontSize: '0.73rem', padding: '0.26rem 0.5rem', color: 'var(--danger)' }}
            >
              🗑️ 清空筆跡
            </button>

            <select
              value={activePage?.paper_template || 'lined'}
              disabled={!activePage}
              onChange={(e) => {
                const tpl = e.target.value;
                updateActivePageState((p) => ({ ...p, paper_template: tpl }), false);
              }}
              style={{
                padding: '0.28rem 0.5rem',
                borderRadius: '6px',
                border: '1px solid var(--border-color)',
                backgroundColor: 'var(--bg-input)',
                color: 'var(--text-main)',
                fontSize: '0.75rem',
              }}
            >
              {PAPER_TEMPLATES.map((t) => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>

            <button
              type="button"
              className="secondary"
              onClick={() => setPaperDarkMode((d) => !d)}
              style={{ fontSize: '0.73rem', padding: '0.26rem 0.5rem' }}
              title="切換深色／淺色紙張底色"
            >
              {paperDarkMode ? '☀️ 淺色紙張' : '🌙 深色紙張'}
            </button>

            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
              <button
                type="button"
                className="secondary"
                onClick={() => setZoom((z) => Math.max(0.5, Math.round((z - 0.15) * 100) / 100))}
                disabled={zoom <= 0.5}
                title="縮小畫布 (Ctrl + -)"
                style={{ fontSize: '0.76rem', padding: '0.24rem 0.48rem' }}
              >
                －
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => setZoom(1)}
                title="重設為 100% (Ctrl + 0)"
                style={{ fontSize: '0.74rem', padding: '0.24rem 0.5rem', minWidth: '54px', fontWeight: 600 }}
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => setZoom((z) => Math.min(2.5, Math.round((z + 0.15) * 100) / 100))}
                disabled={zoom >= 2.5}
                title="放大畫布 (Ctrl + +)"
                style={{ fontSize: '0.76rem', padding: '0.24rem 0.48rem' }}
              >
                ＋
              </button>
            </div>

            <span style={{
              fontSize: '0.72rem',
              fontWeight: 600,
              padding: '0.22rem 0.55rem',
              borderRadius: '9999px',
              backgroundColor: saveStatus === 'error' ? 'var(--danger-bg)' : 'var(--success-bg)',
              color: saveStatus === 'error' ? 'var(--danger)' : 'var(--success)',
            }}>
              {saveStatus === 'saving' ? '⏳ 儲存中...' : saveStatus === 'error' ? '⚠️ 儲存失敗' : '☁️ 自動已儲存'}
            </span>
          </div>
        </div>

        {/* 畫布捲動視區 */}
        <div
          ref={canvasScrollRef}
          style={{ flex: 1, overflow: 'auto', padding: '1.5rem', display: 'flex', flexDirection: 'column', alignItems: 'center' }}
        >
          {!activePage ? (
            <div style={{ margin: 'auto', textAlign: 'center', color: 'var(--text-muted)', maxWidth: '420px' }}>
              <div style={{ fontSize: '2.5rem', marginBottom: '0.5rem' }}>✍️</div>
              <div style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--text-main)', marginBottom: '0.4rem' }}>
                歡迎使用 GoodNotes 風格向量手寫筆記本
              </div>
              <div style={{ fontSize: '0.84rem', lineHeight: 1.5, marginBottom: '0.9rem' }}>
                在左側建立第一本筆記本，即可使用鋼筆、螢光筆、康乃爾紙張模板，並自由拖曳編輯含 LaTeX 數學公式的重點文字方塊。
              </div>
              <button type="button" className="primary" onClick={() => setShowNewForm(true)}>
                ＋ 立即建立筆記本
              </button>
            </div>
          ) : (
            <GoodNotesCanvas
              strokes={activePage.strokes_json || []}
              textBlocks={activePage.text_blocks_json || []}
              paperTemplate={activePage.paper_template || 'lined'}
              paperDarkMode={paperDarkMode}
              backgroundDocId={activePage.background_doc_id}
              backgroundPageNumber={activePage.background_page_number}
              backgroundImageUrl={activePage.background_image_url}
              backgroundDocExtension={activePage.background_doc_extension}
              backgroundDocMimeType={activePage.background_doc_mime_type}
              activeTool={activeTool}
              strokeColor={strokeColor}
              strokeWidth={strokeWidth}
              eraserRadius={strokeWidth <= 1.8 ? 8 : strokeWidth <= 3.5 ? 16 : 28}
              zoom={zoom}
              onStrokesChange={(nextStrokes) => updateActivePageState((p) => ({ ...p, strokes_json: nextStrokes }))}
              onTextBlocksChange={(nextBlocks) => updateActivePageState((p) => ({ ...p, text_blocks_json: nextBlocks }))}
              onRequestSelectTool={(tool) => setActiveTool(tool)}
            />
          )}
        </div>
      </div>

      <ImportLectureModal
        isOpen={importLectureOpen}
        onClose={() => setImportLectureOpen(false)}
        notebookId={selectedNotebookId}
        activePageId={activePageId}
        courses={courses}
        onImportSuccess={async (result) => {
          await loadPages(selectedNotebookId);
          if (result?.insertMode === 'pages' && Array.isArray(result.createdPages) && result.createdPages[0]?.id) {
            setActivePageId(result.createdPages[0].id);
          }
          await loadNotebooks();
        }}
      />
    </div>
  );
}
