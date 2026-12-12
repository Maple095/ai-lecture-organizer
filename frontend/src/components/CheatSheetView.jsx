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

export default function CheatSheetView({ courses = [], onOpenNotebook }) {
  const [selectedCourseId, setSelectedCourseId] = useState('');
  const [documents, setDocuments] = useState([]);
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
    const loadDocuments = async () => {
      try {
        const res = await apiFetch('/api/documents?page=1&limit=100');
        const data = await res.json();
        if (res.ok && data?.success) {
          setDocuments(data.data?.documents || data.documents || []);
        }
      } catch (err) {
        console.error('載入講義列表失敗:', err);
      }
    };
    loadDocuments();
  }, []);

  useEffect(() => {
    const loadSavedCheatSheet = async () => {
      setLoading(true);
      setError('');
      try {
        const qs = selectedCourseId ? `?courseId=${encodeURIComponent(selectedCourseId)}` : '';
        const res = await apiFetch(`/api/analytics/cheatsheet${qs}`);
        const data = await res.json();
        if (res.ok && data?.success) {
          setCheatSheet(data.data || null);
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
    const completed = documents.filter((d) => d.status === 'completed' || !d.status);
    if (!selectedCourseId) return completed;
    return completed.filter((d) => d.course_id === selectedCourseId || d.courseId === selectedCourseId);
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
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.message || data?.error || '生成考前大抄失敗');
      }
      setCheatSheet(data.data);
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
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.message || '儲存失敗');
      }
      setCheatSheet(data.data);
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
    setPreviewState({
      documentId: item.documentId,
      title: item.documentTitle || '講義預覽',
      pageNumber: Number(item.pageNumber) || 1,
      snippet: item.content || '',
    });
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

  return (
    <div className="flex flex-col lg:flex-row h-[calc(100vh-5.5rem)] gap-4 p-4 bg-slate-100 dark:bg-slate-950 text-slate-900 dark:text-slate-100 overflow-hidden">
      {/* 左側控制面板 */}
      <aside className="w-full lg:w-80 shrink-0 flex flex-col gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 overflow-y-auto shadow-sm">
        <div>
          <h2 className="text-lg font-bold flex items-center gap-2 text-slate-900 dark:text-white">
            <span>📄</span> 考前大抄生成器
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            將講義濃縮為高密度 A4 考前急救單，附精準頁碼出處與考點加權。
          </p>
        </div>

        {/* 課程範圍 */}
        <div>
          <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
            課程資料夾範圍
          </label>
          <select
            value={selectedCourseId}
            onChange={(e) => {
              setSelectedCourseId(e.target.value);
              setSelectedDocIds([]);
            }}
            className="w-full px-3 py-2 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            <option value="">全部課程講義</option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name || c.title}
              </option>
            ))}
          </select>
        </div>

        {/* 勾選特定講義 */}
        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">
              指定講義（未勾選則涵蓋範圍內全部）
            </label>
            {selectedDocIds.length > 0 && (
              <button
                type="button"
                onClick={() => setSelectedDocIds([])}
                className="text-[11px] text-indigo-500 hover:underline cursor-pointer"
              >
                清除 ({selectedDocIds.length})
              </button>
            )}
          </div>
          <div className="max-h-36 overflow-y-auto space-y-1 pr-1 border border-slate-200 dark:border-slate-800 rounded-xl p-2 bg-slate-50 dark:bg-slate-800/50">
            {filteredDocuments.length === 0 ? (
              <div className="text-xs text-slate-400 py-2 text-center">尚無已完成解析的講義</div>
            ) : (
              filteredDocuments.map((doc) => {
                const checked = selectedDocIds.includes(doc.id);
                return (
                  <label
                    key={doc.id}
                    className="flex items-center gap-2 text-xs py-1 px-1.5 rounded-lg hover:bg-slate-200/60 dark:hover:bg-slate-700/50 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleDocSelection(doc.id)}
                      className="rounded border-slate-400 text-indigo-600 focus:ring-indigo-500"
                    />
                    <span className="truncate flex-1" title={doc.original_filename || doc.title}>
                      {doc.original_filename || doc.title}
                    </span>
                  </label>
                );
              })
            )}
          </div>
        </div>

        {/* 大抄側重模式 */}
        <div>
          <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
            大抄側重模式
          </label>
          <div className="space-y-1.5">
            {FOCUS_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setFocusMode(m.id)}
                className={`w-full text-left px-3 py-2 rounded-xl border text-xs transition cursor-pointer ${
                  focusMode === m.id
                    ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-200'
                    : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-slate-700 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-600'
                }`}
              >
                <div className="font-semibold">{m.label}</div>
                <div className="text-[11px] opacity-75 mt-0.5">{m.desc}</div>
              </button>
            ))}
          </div>
        </div>

        {/* 考點加權與欄數切換 */}
        <label className="flex items-center gap-2 text-xs font-medium px-3 py-2.5 rounded-xl border border-amber-300/60 dark:border-amber-700/50 bg-amber-50/70 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 cursor-pointer">
          <input
            type="checkbox"
            checked={prioritizeExamHits}
            onChange={(e) => setPrioritizeExamHits(e.target.checked)}
            className="rounded text-amber-600 focus:ring-amber-500"
          />
          <span>🔥 優先納入考古題高頻考點</span>
        </label>

        <div>
          <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
            A4 排版欄數
          </label>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setColumns(2)}
              className={`py-2 px-2 rounded-xl text-xs font-medium border cursor-pointer transition ${
                columns === 2
                  ? 'border-indigo-500 bg-indigo-600 text-white'
                  : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
              }`}
            >
              雙欄標準 A4
            </button>
            <button
              type="button"
              onClick={() => setColumns(3)}
              className={`py-2 px-2 rounded-xl text-xs font-medium border cursor-pointer transition ${
                columns === 3
                  ? 'border-indigo-500 bg-indigo-600 text-white'
                  : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
              }`}
            >
              三欄高密度 A4
            </button>
          </div>
        </div>

        {/* 生成按鈕 */}
        <div className="space-y-2 pt-1">
          <button
            type="button"
            disabled={generating}
            onClick={() => handleGenerate(false)}
            className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold text-sm shadow-md disabled:opacity-50 cursor-pointer transition"
          >
            {generating ? '⏳ AI 正在彙整大抄...' : '✨ AI 生成考前大抄'}
          </button>
          <button
            type="button"
            disabled={generating}
            onClick={() => handleGenerate(true)}
            className="w-full py-2 px-4 rounded-xl border border-indigo-400/50 bg-indigo-50 dark:bg-indigo-950/40 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 text-indigo-700 dark:text-indigo-200 font-medium text-xs disabled:opacity-50 cursor-pointer transition"
          >
            🗜️ 一鍵濃縮為單頁 A4
          </button>
        </div>

        {error && (
          <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/60 border border-rose-300 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-200">
            {error}
          </div>
        )}
      </aside>

      {/* 右側 A4 紙張預覽工作台 */}
      <main className="flex-1 flex flex-col min-w-0 bg-slate-200/70 dark:bg-slate-900/70 border border-slate-300 dark:border-slate-800 rounded-2xl overflow-hidden">
        {/* 頂部工具列 */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 shrink-0">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">預覽縮放：</span>
            {[0.75, 1, 1.25].map((z) => (
              <button
                key={z}
                type="button"
                onClick={() => setZoom(z)}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer transition ${
                  zoom === z
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                {Math.round(z * 100)}%
              </button>
            ))}
            {toast && (
              <span className="ml-2 px-2.5 py-1 rounded-full bg-emerald-100 dark:bg-emerald-900/60 text-emerald-700 dark:text-emerald-200 text-xs font-medium">
                ✓ {toast}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {cheatSheet && (
              <>
                {editMode ? (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleSaveEdits}
                    className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    {saving ? '儲存中...' : '💾 儲存修改'}
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => setEditMode((v) => !v)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-medium border cursor-pointer transition ${
                    editMode
                      ? 'border-amber-500 bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-200'
                      : 'border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
                >
                  {editMode ? '完成編輯' : '✏️ 編輯／精簡模式'}
                </button>
                <button
                  type="button"
                  disabled={exporting}
                  onClick={handleDownloadPdf}
                  className="px-3 py-1.5 rounded-xl bg-slate-800 dark:bg-slate-700 hover:bg-slate-700 dark:hover:bg-slate-600 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  {exporting ? '匯出中...' : '⬇️ 下載 A4 PDF'}
                </button>
                <button
                  type="button"
                  disabled={importingNotebook}
                  onClick={handleImportToNotebook}
                  className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {importingNotebook ? '匯入中...' : '✍️ 匯入 GoodNotes 手寫筆記本'}
                </button>
              </>
            )}
          </div>
        </div>

        {/* A4 紙張捲動畫布 */}
        <div className="flex-1 overflow-auto p-6 flex justify-center items-start">
          {loading ? (
            <div className="text-sm text-slate-500 dark:text-slate-400 mt-16">
              正在載入考前大抄...
            </div>
          ) : !cheatSheet ? (
            <div className="max-w-md text-center mt-16 p-8 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
              <div className="text-4xl mb-3">📄</div>
              <h3 className="text-base font-bold text-slate-800 dark:text-slate-100">
                尚未生成考前大抄
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-2 leading-relaxed">
                在左側選擇課程或講義範圍，點擊「✨ AI 生成考前大抄」，即可自動排版成附帶頁碼出處的 A4 考前急救單。
              </p>
            </div>
          ) : (
            <div
              style={{
                transform: `scale(${zoom})`,
                transformOrigin: 'top center',
                marginBottom: `${(zoom - 1) * 1123}px`,
              }}
              className="transition-transform duration-150"
            >
              {/* 列印級白底 A4 紙張 (794px x 1123px) */}
              <div
                ref={paperRef}
                style={{ width: '794px', minHeight: '1123px', backgroundColor: '#ffffff', color: '#0f172a' }}
                className="shadow-2xl rounded-sm p-7 flex flex-col justify-between border border-slate-300"
              >
                <div>
                  {/* A4 頁首 */}
                  <header className="border-b-2 border-slate-900 pb-2.5 mb-4 flex items-end justify-between gap-4">
                    <div className="flex-1">
                      {editMode ? (
                        <input
                          type="text"
                          value={cheatSheet.title || ''}
                          onChange={(e) => setCheatSheet({ ...cheatSheet, title: e.target.value })}
                          className="w-full text-xl font-extrabold text-slate-900 border-b border-indigo-400 focus:outline-none bg-indigo-50/40 px-1"
                        />
                      ) : (
                        <h1 className="text-xl font-extrabold tracking-tight text-slate-900">
                          {cheatSheet.title || '考前大抄'}
                        </h1>
                      )}
                      {editMode ? (
                        <input
                          type="text"
                          value={cheatSheet.subtitle || ''}
                          onChange={(e) => setCheatSheet({ ...cheatSheet, subtitle: e.target.value })}
                          className="w-full text-xs text-slate-600 mt-1 border-b border-indigo-300 focus:outline-none bg-indigo-50/40 px-1"
                        />
                      ) : (
                        <p className="text-xs text-slate-600 mt-0.5">
                          {cheatSheet.subtitle || '核心公式與考點速查'}
                        </p>
                      )}
                    </div>
                    <div className="text-right text-[11px] text-slate-600 shrink-0 leading-tight">
                      <div className="font-semibold text-slate-800">{selectedCourseName}</div>
                      <div>{new Date(cheatSheet.updatedAt || Date.now()).toLocaleDateString('zh-TW')}</div>
                      <div className="text-indigo-700 font-medium">
                        {FOCUS_MODES.find((m) => m.id === (cheatSheet.focusMode || focusMode))?.label || '全能綜合'}
                      </div>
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
                                        updateSectionItem(secIdx, itemIdx, 'concept', e.target.value)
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
                    <div className="font-bold text-slate-800 mb-1">📚 本頁大抄來源索引（Source Index）</div>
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
              </div>
            </div>
          )}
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
