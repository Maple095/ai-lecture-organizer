import React, { useState, useEffect, useRef, useMemo } from 'react';
import { apiFetch } from '../utils/api';
import { readStoredAiSettings } from './AiSettingsModal';
import { exportElementToPdfBlob } from '../utils/notePdfGenerator';
import MarkdownRenderer from './MarkdownRenderer';
import RightPreviewDrawer from './RightPreviewDrawer';

const FOCUS_MODES = [
  { id: 'comprehensive', label: '全能綜合', desc: '涵蓋核心定義、公式與考點' },
  { id: 'formulas', label: '公式與定理速查', desc: '聚焦數學公式、定理與條件' },
  { id: 'comparisons', label: '易混淆對比與陷阱', desc: '整理比較表格與常見考題陷阱' },
];

export default function CheatSheetView({
  courses = [],
  documents: propDocuments = [],
  selectedCourseId: propCourseId = '',
  onOpenPreview,
  onOpenNotebook,
}) {
  const [selectedCourseId, setSelectedCourseId] = useState(propCourseId || '');
  const [documents, setDocuments] = useState(Array.isArray(propDocuments) ? propDocuments : []);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [selectedDocIds, setSelectedDocIds] = useState([]);
  const [focusMode, setFocusMode] = useState('comprehensive');
  const [prioritizeExamHits, setPrioritizeExamHits] = useState(true);
  const [columns, setColumns] = useState(2);
  const [zoom, setZoom] = useState(1);

  const [cheatSheet, setCheatSheet] = useState(null);
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [importingNotebook, setImportingNotebook] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [previewState, setPreviewState] = useState(null);

  const paperRef = useRef(null);

  useEffect(() => {
    if (propCourseId !== undefined) {
      setSelectedCourseId(propCourseId || '');
    }
  }, [propCourseId]);

  useEffect(() => {
    if (Array.isArray(propDocuments) && propDocuments.length > 0) {
      setDocuments(propDocuments);
      return;
    }
    const loadDocuments = async () => {
      setLoadingDocs(true);
      try {
        const res = await apiFetch('/api/documents?page=1&limit=100');
        const json = await res.json();
        if (res.ok && json?.success) {
          const items = json.data?.items || json.data?.documents || json.documents || [];
          setDocuments(items);
        }
      } catch (err) {
        console.error('載入講義列表失敗:', err);
      } finally {
        setLoadingDocs(false);
      }
    };
    loadDocuments();
  }, [propDocuments]);

  useEffect(() => {
    const loadSavedCheatSheet = async () => {
      setLoading(true);
      setError('');
      try {
        const qs = selectedCourseId ? `?courseId=${encodeURIComponent(selectedCourseId)}` : '';
        const res = await apiFetch(`/api/analytics/cheatsheet${qs}`);
        const json = await res.json();
        if (res.ok && json?.success) {
          setCheatSheet(json.data || null);
        }
      } catch (err) {
        console.error('讀取已儲存大抄失敗:', err);
      } finally {
        setLoading(false);
      }
    };
    loadSavedCheatSheet();
  }, [selectedCourseId]);

  const filteredDocuments = useMemo(() => {
    const validLectures = (documents || []).filter((doc) => {
      const status = doc.status;
      const isReady = status !== 'error' && status !== 'processing';
      const isNotExam = doc.doc_category !== 'exam' && doc.docCategory !== 'exam';
      return isReady && isNotExam;
    });
    if (!selectedCourseId) return validLectures;
    return validLectures.filter(
      (doc) => doc.course_id === selectedCourseId || doc.courseId === selectedCourseId
    );
  }, [documents, selectedCourseId]);

  const toggleDocSelection = (docId) => {
    setSelectedDocIds((prev) =>
      prev.includes(docId) ? prev.filter((id) => id !== docId) : [...prev, docId]
    );
  };

  const showToast = (msg) => {
    setToast(msg);
    setTimeout(() => setToast(''), 3200);
  };

  const handleGenerate = async (condenseToOnePage = false) => {
    setGenerating(true);
    setError('');
    setEditMode(false);
    try {
      const ai = readStoredAiSettings();
      const res = await apiFetch('/api/analytics/cheatsheet/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          courseId: selectedCourseId || null,
          documentIds: selectedDocIds,
          focusMode,
          prioritizeExamHits,
          condenseToOnePage,
          apiKey: ai.apiKey || undefined,
          baseUrl: ai.baseUrl || undefined,
          model: ai.model || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        throw new Error(json?.message || json?.error?.message || json?.error || '生成考前大抄失敗');
      }
      setCheatSheet(json.data);
      showToast(condenseToOnePage ? '已濃縮為單頁 A4 考前大抄' : '考前大抄生成完成');
    } catch (err) {
      setError(err.message || '生成失敗，請確認已上傳講義並設定 AI 金鑰');
    } finally {
      setGenerating(false);
    }
  };

  const handleSaveEdits = async () => {
    if (!cheatSheet) return;
    setSaving(true);
    setError('');
    try {
      const res = await apiFetch('/api/analytics/cheatsheet/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          courseId: selectedCourseId || cheatSheet.courseId || null,
          title: cheatSheet.title,
          subtitle: cheatSheet.subtitle,
          focusMode: cheatSheet.focusMode || focusMode,
          sections: cheatSheet.sections || [],
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        throw new Error(json?.message || '儲存失敗');
      }
      setCheatSheet(json.data);
      setEditMode(false);
      showToast('已儲存大抄修改');
    } catch (err) {
      setError(err.message || '儲存修改失敗');
    } finally {
      setSaving(false);
    }
  };

  const updateSectionItem = (secIdx, itemIdx, field, value) => {
    setCheatSheet((prev) => {
      if (!prev) return prev;
      const nextSections = prev.sections.map((sec, sIdx) => {
        if (sIdx !== secIdx) return sec;
        return {
          ...sec,
          items: sec.items.map((item, iIdx) =>
            iIdx === itemIdx ? { ...item, [field]: value } : item
          ),
        };
      });
      return { ...prev, sections: nextSections };
    });
  };

  const deleteSectionItem = (secIdx, itemIdx) => {
    setCheatSheet((prev) => {
      if (!prev) return prev;
      const nextSections = prev.sections
        .map((sec, sIdx) => {
          if (sIdx !== secIdx) return sec;
          return {
            ...sec,
            items: sec.items.filter((_, iIdx) => iIdx !== itemIdx),
          };
        })
        .filter((sec) => sec.items.length > 0);
      return { ...prev, sections: nextSections };
    });
  };

  const handleOpenSourcePreview = (item) => {
    if (!item?.documentId) return;
    const nextPreview = {
      documentId: item.documentId,
      title: item.documentTitle || '講義預覽',
      pageNumber: Number(item.pageNumber) || 1,
      snippet: item.content || '',
    };
    if (onOpenPreview) {
      onOpenPreview(nextPreview);
    } else {
      setPreviewState(nextPreview);
    }
  };

  const handleDownloadPdf = async () => {
    if (!paperRef.current || !cheatSheet) return;
    setExporting(true);
    setError('');
    try {
      const safeTitle = (cheatSheet.title || '考前大抄').replace(/[^\w\u4e00-\u9fa5\-_]/g, '_');
      const { blob, filename } = await exportElementToPdfBlob(
        paperRef.current,
        `${safeTitle}.pdf`
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast('已下載 A4 PDF');
    } catch (err) {
      setError(err.message || '匯出 PDF 失敗');
    } finally {
      setExporting(false);
    }
  };

  const handleImportToNotebook = async () => {
    if (!paperRef.current || !cheatSheet) return;
    setImportingNotebook(true);
    setError('');
    try {
      const dateStr = new Date().toISOString().slice(0, 10);
      const safeTitle = (cheatSheet.title || '考前大抄').replace(/[^\w\u4e00-\u9fa5\-_]/g, '_');
      const { blob, pageCount, filename } = await exportElementToPdfBlob(
        paperRef.current,
        `${safeTitle}_${dateStr}.pdf`
      );

      const formData = new FormData();
      formData.append('file', blob, filename);
      if (selectedCourseId) formData.append('courseId', selectedCourseId);
      formData.append('tags', '考前大抄');

      const uploadRes = await apiFetch('/api/documents/upload', {
        method: 'POST',
        body: formData,
      });
      const uploadData = await uploadRes.json();
      if (!uploadRes.ok || !uploadData?.success) {
        throw new Error(uploadData?.message || '上傳大抄 PDF 失敗');
      }
      const docId = uploadData.data?.document?.id || uploadData.data?.id;
      if (!docId) throw new Error('無法取得上傳文件 ID');

      const nbRes = await apiFetch('/api/notebooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: `📄 ${cheatSheet.title || '考前大抄'} (${dateStr})`,
          courseId: selectedCourseId || null,
          coverColor: '#dc2626',
          paperTemplate: 'blank',
        }),
      });
      const nbData = await nbRes.json();
      if (!nbRes.ok || !nbData?.success) {
        throw new Error(nbData?.message || '建立筆記本失敗');
      }
      const notebookId = nbData.data?.id;

      const pages = Array.from({ length: Math.max(1, pageCount || 1) }, (_, idx) => idx + 1);
      const importRes = await apiFetch(`/api/notebooks/${notebookId}/import-document`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          documentId: docId,
          pageNumbers: pages,
          insertMode: 'pages',
        }),
      });
      const importData = await importRes.json();
      if (!importRes.ok || !importData?.success) {
        throw new Error(importData?.message || '匯入筆記本分頁失敗');
      }

      showToast('已匯入 GoodNotes 手寫筆記本');
      if (onOpenNotebook) {
        onOpenNotebook(notebookId);
      }
    } catch (err) {
      setError(err.message || '匯入筆記本失敗');
    } finally {
      setImportingNotebook(false);
    }
  };

  const sourceIndexList = useMemo(() => {
    if (!cheatSheet?.sections) return [];
    const map = new Map();
    for (const sec of cheatSheet.sections) {
      for (const item of sec.items || []) {
        const key = item.documentId || item.documentTitle;
        if (!key) continue;
        if (!map.has(key)) {
          map.set(key, {
            documentId: item.documentId,
            title: item.documentTitle || '未命名講義',
            pages: new Set(),
          });
        }
        if (item.pageNumber) {
          map.get(key).pages.add(Number(item.pageNumber));
        }
      }
    }
    return Array.from(map.values()).map((entry) => ({
      ...entry,
      pages: Array.from(entry.pages).sort((a, b) => a - b),
    }));
  }, [cheatSheet]);

  const selectedCourseName = useMemo(() => {
    if (!selectedCourseId) return '全部課程';
    const found = courses.find((c) => c.id === selectedCourseId);
    return found?.name || found?.title || '指定課程';
  }, [courses, selectedCourseId]);

  const activeModeLabel = useMemo(() => {
    const modeId = cheatSheet?.focusMode || focusMode;
    return FOCUS_MODES.find((m) => m.id === modeId)?.label || '全能綜合';
  }, [cheatSheet, focusMode]);

  return (
    <div className="flex flex-col lg:flex-row h-[calc(100vh-64px)] overflow-hidden bg-slate-950 text-slate-100">
      {/* 左側固定設定側邊欄 */}
      <aside className="w-full lg:w-[360px] shrink-0 overflow-y-auto border-b lg:border-b-0 lg:border-r border-slate-800 bg-slate-900/90 p-5 space-y-5">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-xl shrink-0">
            📄
          </div>
          <div>
            <h2 className="text-base font-bold text-white tracking-tight">考前大抄生成器</h2>
            <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
              濃縮講義為高密度 A4 考前急救單，附頁碼出處與考點加權。
            </p>
          </div>
        </div>

        {/* 課程資料夾範圍 */}
        <div>
          <label className="block text-xs font-semibold text-slate-300 mb-1.5">
            課程資料夾範圍
          </label>
          <select
            value={selectedCourseId}
            onChange={(e) => {
              setSelectedCourseId(e.target.value);
              setSelectedDocIds([]);
            }}
            className="w-full rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            <option value="">全部課程講義</option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name || c.title}
              </option>
            ))}
          </select>
        </div>

        {/* 指定講義清單 */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className="text-xs font-semibold text-slate-300">
              指定講義（未勾選則涵蓋全部）
            </label>
            {selectedDocIds.length > 0 && (
              <button
                type="button"
                onClick={() => setSelectedDocIds([])}
                className="text-[11px] text-indigo-400 hover:text-indigo-300 hover:underline cursor-pointer"
              >
                清除 ({selectedDocIds.length})
              </button>
            )}
          </div>
          <div className="max-h-40 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 space-y-1.5">
            {loadingDocs ? (
              <div className="text-xs text-slate-400 py-3 text-center">載入講義清單中...</div>
            ) : filteredDocuments.length === 0 ? (
              <div className="text-xs text-slate-500 py-3 text-center">尚無已完成解析的講義</div>
            ) : (
              filteredDocuments.map((doc) => {
                const checked = selectedDocIds.includes(doc.id);
                const displayName = doc.original_filename || doc.title || '未命名講義';
                const pageCount = doc.page_count || doc.pageCount;
                return (
                  <label
                    key={doc.id}
                    className={`flex items-center gap-2.5 text-xs py-1.5 px-2 rounded-md cursor-pointer transition ${
                      checked
                        ? 'bg-indigo-500/15 text-indigo-100'
                        : 'text-slate-300 hover:bg-slate-800/70'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleDocSelection(doc.id)}
                      className="rounded border-slate-600 bg-slate-800 text-indigo-500 focus:ring-indigo-500 shrink-0"
                    />
                    <span className="truncate flex-1" title={displayName}>
                      {displayName}
                    </span>
                    {pageCount ? (
                      <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 text-[10px] shrink-0">
                        {pageCount} 頁
                      </span>
                    ) : null}
                  </label>
                );
              })
            )}
          </div>
        </div>

        {/* 大抄側重模式 */}
        <div>
          <label className="block text-xs font-semibold text-slate-300 mb-2">
            大抄側重模式
          </label>
          <div className="space-y-2">
            {FOCUS_MODES.map((m) => {
              const active = focusMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setFocusMode(m.id)}
                  className={`w-full text-left px-3.5 py-2.5 rounded-xl border text-xs transition cursor-pointer ${
                    active
                      ? 'border-indigo-500 bg-indigo-500/15 ring-1 ring-indigo-500/40 text-indigo-100'
                      : 'border-slate-800 bg-slate-800/50 text-slate-300 hover:border-slate-700 hover:bg-slate-800/80'
                  }`}
                >
                  <div className="font-semibold flex items-center justify-between">
                    <span>{m.label}</span>
                    {active && <span className="text-[10px] text-indigo-400">已選取</span>}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">{m.desc}</div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 考點加權開關 */}
        <label className="flex items-center gap-2.5 text-xs font-medium px-3.5 py-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-200 cursor-pointer hover:bg-amber-500/15 transition">
          <input
            type="checkbox"
            checked={prioritizeExamHits}
            onChange={(e) => setPrioritizeExamHits(e.target.checked)}
            className="rounded border-amber-500/50 bg-slate-900 text-amber-500 focus:ring-amber-500"
          />
          <span>🔥 優先納入考古題高頻考點</span>
        </label>

        {/* A4 排版欄數 */}
        <div>
          <label className="block text-xs font-semibold text-slate-300 mb-1.5">
            A4 排版欄數
          </label>
          <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-slate-950/70 border border-slate-800">
            <button
              type="button"
              onClick={() => setColumns(2)}
              className={`py-2 px-2 rounded-lg text-xs font-medium cursor-pointer transition ${
                columns === 2
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              雙欄標準 A4
            </button>
            <button
              type="button"
              onClick={() => setColumns(3)}
              className={`py-2 px-2 rounded-lg text-xs font-medium cursor-pointer transition ${
                columns === 3
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              三欄高密度 A4
            </button>
          </div>
        </div>

        {/* 底部主動作區 */}
        <div className="space-y-2.5 pt-1">
          <button
            type="button"
            disabled={generating}
            onClick={() => handleGenerate(false)}
            className="w-full py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 font-medium text-sm text-white shadow-lg shadow-indigo-500/20 disabled:opacity-50 cursor-pointer transition"
          >
            {generating ? '⏳ AI 正在彙整大抄...' : '✨ AI 生成考前大抄'}
          </button>
          <button
            type="button"
            disabled={generating}
            onClick={() => handleGenerate(true)}
            className="w-full py-2 rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-800 text-slate-200 font-medium text-xs disabled:opacity-50 cursor-pointer transition"
          >
            🗜️ 一鍵濃縮為單頁 A4
          </button>
        </div>

        {error && (
          <div className="p-3 rounded-lg bg-rose-950/70 border border-rose-800/80 text-xs text-rose-200">
            {error}
          </div>
        )}
      </aside>

      {/* 右側置中 A4 預覽工作台 */}
      <main className="flex-1 flex flex-col overflow-hidden bg-slate-950">
        {/* 頂部懸浮工具列 */}
        <div className="h-14 shrink-0 border-b border-slate-800 bg-slate-900/70 px-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-slate-400">縮放：</span>
            <div className="flex items-center gap-1 bg-slate-950/80 border border-slate-800 rounded-lg p-0.5">
              {[0.75, 1, 1.25].map((z) => (
                <button
                  key={z}
                  type="button"
                  onClick={() => setZoom(z)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition ${
                    zoom === z
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {Math.round(z * 100)}%
                </button>
              ))}
            </div>
            {toast && (
              <span className="ml-2 px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-medium">
                ✓ {toast}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2.5">
            {cheatSheet && (
              <>
                {editMode && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleSaveEdits}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50 transition"
                  >
                    {saving ? '儲存中...' : '💾 儲存修改'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setEditMode((v) => !v)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer transition ${
                    editMode
                      ? 'border-amber-500/60 bg-amber-500/15 text-amber-200'
                      : 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
                  }`}
                >
                  {editMode ? '完成編輯' : '✏️ 編輯／精簡模式'}
                </button>
                <button
                  type="button"
                  disabled={exporting}
                  onClick={handleDownloadPdf}
                  className="px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-medium cursor-pointer disabled:opacity-50 transition"
                >
                  {exporting ? '匯出中...' : '⬇️ 下載 A4 PDF'}
                </button>
                <button
                  type="button"
                  disabled={importingNotebook}
                  onClick={handleImportToNotebook}
                  className="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50 shadow-sm shadow-indigo-500/20 transition"
                >
                  {importingNotebook ? '匯入中...' : '✍️ 匯入 GoodNotes 手寫筆記本'}
                </button>
              </>
            )}
          </div>
        </div>

        {/* 可捲動置中畫布區 */}
        <div className="flex-1 overflow-auto p-8 flex justify-center items-start">
          <div
            style={{
              transform: `scale(${zoom})`,
              transformOrigin: 'top center',
              marginBottom: `${(zoom - 1) * 1123}px`,
            }}
            className="transition-transform duration-150"
          >
            {/* 列印級白底 A4 紙張 */}
            <div
              ref={paperRef}
              className="w-[794px] min-h-[1123px] bg-white text-slate-900 shadow-2xl rounded-sm p-8 flex flex-col justify-between"
            >
              {loading ? (
                <div className="flex-1 flex items-center justify-center">
                  <div className="text-sm text-slate-500">⏳ 正在載入考前大抄...</div>
                </div>
              ) : !cheatSheet ? (
                <>
                  {/* 空白狀態 A4 頁首 */}
                  <header className="flex justify-between items-end border-b-2 border-slate-800 pb-3 mb-5 gap-4">
                    <div>
                      <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">
                        考前急救大抄（A4 預覽）
                      </h1>
                      <p className="text-xs text-slate-500 mt-1">
                        高密度重點公式、考點加權與精準頁碼索引
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-end gap-1.5 shrink-0">
                      <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[11px] font-medium">
                        {selectedCourseName}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 text-[11px] font-medium">
                        {activeModeLabel}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[11px]">
                        {new Date().toLocaleDateString('zh-TW')}
                      </span>
                    </div>
                  </header>

                  {/* 空白狀態中央虛線框佔位提示 */}
                  <div className="flex-1 flex items-center justify-center py-12">
                    <div className="max-w-md w-full border-2 border-dashed border-slate-300 rounded-xl p-10 text-center bg-slate-50/70">
                      <div className="text-4xl mb-3">📄</div>
                      <h3 className="text-base font-bold text-slate-800">尚未生成考前大抄</h3>
                      <p className="text-xs text-slate-500 mt-2 leading-relaxed">
                        從左側選擇講義並點擊「✨ AI 生成考前大抄」，系統將自動為您整理雙欄／三欄重點與頁碼索引。
                      </p>
                    </div>
                  </div>

                  <footer className="pt-3 border-t border-slate-200 text-[10px] text-slate-400 flex justify-between">
                    <span>A4 列印標準尺寸（210mm × 297mm）</span>
                    <span>支援 LaTeX 數學公式與一鍵匯出 PDF</span>
                  </footer>
                </>
              ) : (
                <>
                  <div>
                    {/* A4 頁首橫幅 */}
                    <header className="flex justify-between items-end border-b-2 border-slate-800 pb-3 mb-5 gap-4">
                      <div className="flex-1 min-w-0">
                        {editMode ? (
                          <input
                            type="text"
                            value={cheatSheet.title || ''}
                            onChange={(e) => setCheatSheet({ ...cheatSheet, title: e.target.value })}
                            className="w-full text-2xl font-extrabold text-slate-900 border-b border-indigo-400 focus:outline-none bg-indigo-50/40 px-1"
                          />
                        ) : (
                          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 leading-tight">
                            {cheatSheet.title || '考前大抄'}
                          </h1>
                        )}
                        {editMode ? (
                          <input
                            type="text"
                            value={cheatSheet.subtitle || ''}
                            onChange={(e) =>
                              setCheatSheet({ ...cheatSheet, subtitle: e.target.value })
                            }
                            className="w-full text-xs text-slate-600 mt-1 border-b border-indigo-300 focus:outline-none bg-indigo-50/40 px-1"
                          />
                        ) : (
                          <p className="text-xs text-slate-600 mt-1">
                            {cheatSheet.subtitle || '核心公式與考點速查'}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-1.5 shrink-0">
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 border border-slate-200 text-slate-800 text-[11px] font-semibold">
                          {selectedCourseName}
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700 text-[11px] font-semibold">
                          {activeModeLabel}
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 border border-slate-200 text-slate-600 text-[11px]">
                          {new Date(cheatSheet.updatedAt || Date.now()).toLocaleDateString('zh-TW')}
                        </span>
                      </div>
                    </header>

                    {/* 內容區塊 */}
                    <div className="space-y-4">
                      {(cheatSheet.sections || []).map((section, secIdx) => (
                        <section key={`${section.heading}-${secIdx}`}>
                          <h2 className="text-xs font-bold uppercase tracking-wider text-white bg-slate-800 px-2.5 py-1 rounded-sm mb-2">
                            {section.heading}
                          </h2>
                          <div
                            className={`grid gap-2.5 ${
                              columns === 3 ? 'grid-cols-3' : 'grid-cols-2'
                            }`}
                          >
                            {(section.items || []).map((item, itemIdx) => (
                              <div
                                key={`${item.concept}-${itemIdx}`}
                                className={`relative rounded-md border p-2.5 text-xs leading-snug break-inside-avoid ${
                                  Number(item.examHitCount) > 0
                                    ? 'border-rose-300 bg-rose-50/40'
                                    : 'border-slate-200 bg-slate-50/60'
                                }`}
                              >
                                <div className="flex items-start justify-between gap-1.5 mb-1">
                                  <div className="font-bold text-slate-900 text-[12px] leading-tight">
                                    {editMode ? (
                                      <input
                                        type="text"
                                        value={item.concept || ''}
                                        onChange={(e) =>
                                          updateSectionItem(
                                            secIdx,
                                            itemIdx,
                                            'concept',
                                            e.target.value
                                          )
                                        }
                                        className="w-full border border-indigo-300 rounded px-1 py-0.5 text-[11px] bg-white"
                                      />
                                    ) : (
                                      item.concept
                                    )}
                                  </div>
                                  <div className="flex items-center gap-1 shrink-0">
                                    {Number(item.examHitCount) > 0 && (
                                      <span className="px-1.5 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-bold">
                                        🔥 考過 {item.examHitCount} 次
                                      </span>
                                    )}
                                    {item.documentTitle && (
                                      <button
                                        type="button"
                                        onClick={() => handleOpenSourcePreview(item)}
                                        title="點擊開啟對應講義頁碼"
                                        className="px-1.5 py-0.5 rounded bg-indigo-100 hover:bg-indigo-200 text-indigo-800 text-[10px] font-medium cursor-pointer transition"
                                      >
                                        📄 {item.documentTitle} · p.{item.pageNumber || 1}
                                      </button>
                                    )}
                                    {editMode && (
                                      <button
                                        type="button"
                                        onClick={() => deleteSectionItem(secIdx, itemIdx)}
                                        title="刪除此卡片"
                                        className="px-1.5 py-0.5 rounded bg-rose-100 hover:bg-rose-200 text-rose-700 text-[10px] font-bold cursor-pointer"
                                      >
                                        ✕
                                      </button>
                                    )}
                                  </div>
                                </div>

                                {editMode ? (
                                  <textarea
                                    rows={3}
                                    value={item.content || ''}
                                    onChange={(e) =>
                                      updateSectionItem(secIdx, itemIdx, 'content', e.target.value)
                                    }
                                    className="w-full border border-indigo-300 rounded p-1 text-[11px] bg-white text-slate-900 font-mono"
                                  />
                                ) : (
                                  <div className="text-[11px] text-slate-800 cheatsheet-markdown">
                                    <MarkdownRenderer content={item.content || ''} />
                                  </div>
                                )}

                                {(item.tip || editMode) && (
                                  <div className="mt-1.5 pt-1 border-t border-dashed border-slate-300 text-[10px] text-amber-800 font-medium">
                                    {editMode ? (
                                      <input
                                        type="text"
                                        placeholder="速記口訣或陷阱..."
                                        value={item.tip || ''}
                                        onChange={(e) =>
                                          updateSectionItem(secIdx, itemIdx, 'tip', e.target.value)
                                        }
                                        className="w-full border border-amber-300 rounded px-1 py-0.5 text-[10px] bg-white"
                                      />
                                    ) : (
                                      <>💡 {item.tip}</>
                                    )}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        </section>
                      ))}
                    </div>
                  </div>

                  {/* A4 頁尾來源索引表 */}
                  {sourceIndexList.length > 0 && (
                    <footer className="mt-6 pt-2.5 border-t border-slate-300 text-[10px] text-slate-600">
                      <div className="font-bold text-slate-800 mb-1">
                        📚 本頁大抄來源索引（Source Index）
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-1">
                        {sourceIndexList.map((src) => (
                          <span key={src.documentId || src.title}>
                            <strong className="text-slate-800">{src.title}</strong>：p.
                            {src.pages.length > 0 ? src.pages.join(', ') : '1'}
                          </span>
                        ))}
                      </div>
                    </footer>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </main>

      {/* 右側講義原文預覽抽屜 */}
      {previewState && (
        <RightPreviewDrawer
          previewState={previewState}
          onClose={() => setPreviewState(null)}
        />
      )}
    </div>
  );
}
