import React, { useState, useEffect, useRef, useMemo } from 'react';
import { apiFetch, safeParseJsonResponse } from '../utils/api';
import { readStoredAiSettings } from './AiSettingsModal';
import { exportElementToPdfBlob, exportElementToSingleA4Pdf } from '../utils/notePdfGenerator';
import MarkdownRenderer from './MarkdownRenderer';
import RightPreviewDrawer from './RightPreviewDrawer';
import './CheatSheetView.css';

const A4_HEIGHT_PX = 1123;
// 超過一頁但在這個比例內，下載時等比例縮小成單頁（字級約縮到 80% 仍可閱讀）
const MAX_SHRINK_RATIO = 1.25;

const FOCUS_MODES = [
  { id: 'comprehensive', label: '全能綜合', desc: '涵蓋核心定義、公式與考點' },
  { id: 'formulas', label: '公式與定理速查', desc: '聚焦數學公式、定理與條件' },
  { id: 'comparisons', label: '易混淆對比與陷阱', desc: '整理比較表格與常見考題陷阱' },
];

export default function CheatSheetView({
  courses = [],
  documents: propDocuments,
  selectedCourseId: propCourseId = '',
  onOpenPreview,
  onOpenNotebook,
}) {
  const [selectedCourseId, setSelectedCourseId] = useState(propCourseId || '');
  const [documents, setDocuments] = useState(() =>
    Array.isArray(propDocuments) ? propDocuments : []
  );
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
  const [heatmapData, setHeatmapData] = useState({ totalExamDocs: 0, hotspots: [] });
  const [scanningHeatmap, setScanningHeatmap] = useState(false);
  const [heatmapStripOpen, setHeatmapStripOpen] = useState(true);

  const paperRef = useRef(null);
  // 目前內容換算成幾頁 A4（1123px = 297mm），用來提示是否能塞進一張紙
  const [pageFill, setPageFill] = useState(1);
  const hasFetchedDocsRef = useRef(false);

  useEffect(() => {
    if (propCourseId !== undefined) {
      setSelectedCourseId(propCourseId || '');
    }
  }, [propCourseId]);

  useEffect(() => {
    if (Array.isArray(propDocuments) && propDocuments.length > 0) {
      setDocuments(propDocuments);
    }
  }, [propDocuments]);

  useEffect(() => {
    if (hasFetchedDocsRef.current) return;
    if (Array.isArray(propDocuments) && propDocuments.length > 0) {
      hasFetchedDocsRef.current = true;
      return;
    }
    hasFetchedDocsRef.current = true;

    let cancelled = false;
    const loadDocuments = async () => {
      setLoadingDocs(true);
      try {
        const res = await apiFetch('/api/documents?page=1&limit=100');
        const json = await res.json();
        if (!cancelled && res.ok && json?.success) {
          const items = json.data?.items || json.data?.documents || json.documents || [];
          setDocuments(items);
        }
      } catch (err) {
        console.error('載入講義列表失敗:', err);
      } finally {
        if (!cancelled) setLoadingDocs(false);
      }
    };
    loadDocuments();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const loadSavedCheatSheet = async () => {
      setLoading(true);
      setError('');
      try {
        const qs = selectedCourseId ? `?courseId=${encodeURIComponent(selectedCourseId)}` : '';
        const res = await apiFetch(`/api/analytics/cheatsheet${qs}`);
        const json = await res.json();
        if (!cancelled && res.ok && json?.success) {
          setCheatSheet(json.data || null);
        }
      } catch (err) {
        console.error('讀取已儲存大抄失敗:', err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    loadSavedCheatSheet();
    return () => {
      cancelled = true;
    };
  }, [selectedCourseId]);

  useEffect(() => {
    let cancelled = false;
    const loadHeatmap = async () => {
      try {
        const qs = selectedCourseId ? `?courseId=${encodeURIComponent(selectedCourseId)}` : '';
        const res = await apiFetch(`/api/analytics/heatmap${qs}`);
        const json = await res.json();
        if (!cancelled && res.ok && json?.success && json.data) {
          setHeatmapData({
            totalExamDocs: Number(json.data.totalExamDocs || 0),
            hotspots: Array.isArray(json.data.hotspots) ? json.data.hotspots : [],
          });
        }
      } catch (err) {
        console.error('讀取考點熱力圖失敗:', err);
      }
    };
    loadHeatmap();
    return () => {
      cancelled = true;
    };
  }, [selectedCourseId]);

  const detectedExamCount = useMemo(() => {
    const examDocs = (documents || []).filter((doc) => {
      const isExam = doc.doc_category === 'exam' || doc.docCategory === 'exam';
      if (!isExam) return false;
      if (!selectedCourseId) return true;
      return doc.course_id === selectedCourseId || doc.courseId === selectedCourseId;
    });
    return Math.max(examDocs.length, Number(heatmapData.totalExamDocs || 0));
  }, [documents, selectedCourseId, heatmapData.totalExamDocs]);

  const handleScanHeatmap = async () => {
    setScanningHeatmap(true);
    setError('');
    try {
      const res = await apiFetch('/api/analytics/heatmap', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courseId: selectedCourseId || null }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        throw new Error(json?.message || json?.error?.message || '掃描考點熱力圖失敗');
      }
      setHeatmapData({
        totalExamDocs: Number(json.data?.totalExamDocs || 0),
        hotspots: Array.isArray(json.data?.hotspots) ? json.data.hotspots : [],
      });
      showToast('考點熱力圖掃描完成');
    } catch (err) {
      setError(err.message || '掃描考點熱力圖失敗');
    } finally {
      setScanningHeatmap(false);
    }
  };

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
    const matchedDoc = documents.find((d) => d.id === item.documentId);
    const citedPagesMap = new Map();
    if (cheatSheet?.sections) {
      for (const sec of cheatSheet.sections) {
        for (const it of sec.items || []) {
          if (it.documentId === item.documentId && it.pageNumber) {
            const p = Number(it.pageNumber);
            if (!citedPagesMap.has(p)) {
              citedPagesMap.set(p, {
                pageNumber: p,
                snippet: it.sourceQuote || `${it.concept || ''} ${it.content || ''}`.trim(),
                highlightQuery: it.concept || '',
              });
            }
          }
        }
      }
    }
    const citedPages = Array.from(citedPagesMap.values()).sort((a, b) => a.pageNumber - b.pageNumber);

    const nextPreview = {
      documentId: item.documentId,
      filename: item.documentTitle || matchedDoc?.original_filename || '講義預覽',
      title: item.documentTitle || matchedDoc?.original_filename || '講義預覽',
      fileExtension: matchedDoc?.file_extension || '',
      mimeType: matchedDoc?.mime_type || '',
      pageNumber: Number(item.pageNumber) || 1,
      snippet: item.sourceQuote || `${item.concept || ''} ${item.content || ''}`.trim(),
      sourceQuote: item.sourceQuote || '',
      highlightQuery: item.concept || '',
      // 讓預覽抽屜比對「這張卡片的說法」與原文，標出確切依據的句子
      answerSentence: `${item.concept ? `${item.concept}：` : ''}${item.content || ''}`.replace(/\$/g, '').trim(),
      citedPages,
    };
    if (onOpenPreview) {
      onOpenPreview(nextPreview);
    } else {
      setPreviewState(nextPreview);
    }
  };

  useEffect(() => {
    const el = paperRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => {
      // 紙張有 min-height: 1123px，量的是實際內容高度
      const content = el.firstElementChild;
      const footer = el.querySelector('.a4-footer');
      const styles = getComputedStyle(el);
      const padding = (parseFloat(styles.paddingTop) || 0) + (parseFloat(styles.paddingBottom) || 0);
      const contentHeight = (content?.offsetHeight || 0) + (footer ? footer.offsetHeight + 16 : 0) + padding;
      setPageFill(Math.max(contentHeight, 1) / A4_HEIGHT_PX);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [cheatSheet, columns, editMode, loading]);

  const fitsOnOnePage = pageFill <= 1.02;
  const canShrinkToOnePage = pageFill <= MAX_SHRINK_RATIO;

  const handleDownloadPdf = async () => {
    if (!paperRef.current || !cheatSheet) return;
    setExporting(true);
    setError('');
    try {
      const safeTitle = (cheatSheet.title || '考前大抄').replace(/[^\w\u4e00-\u9fa5\-_]/g, '_');
      // 一張紙放得下（或略超過、可等比例縮小）就輸出單頁 A4，否則才分頁
      const { blob, filename, pageCount } = canShrinkToOnePage
        ? await exportElementToSingleA4Pdf(paperRef.current, `${safeTitle}.pdf`)
        : await exportElementToPdfBlob(paperRef.current, `${safeTitle}.pdf`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      // 太早釋放網址會讓部分瀏覽器把檔名變成 download
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      showToast(pageCount === 1 ? '已下載單頁 A4 PDF' : `已下載 A4 PDF（共 ${pageCount} 頁）`);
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

      const uploadRes = await apiFetch('/api/notebooks/upload-background', {
        method: 'POST',
        body: formData,
      });
      const uploadData = await safeParseJsonResponse(uploadRes);
      if (!uploadData?.success) {
        throw new Error(uploadData?.message || '上傳大抄底圖失敗');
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
      const nbData = await safeParseJsonResponse(nbRes);
      if (!nbData?.success) {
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
      const importData = await safeParseJsonResponse(importRes);
      if (!importData?.success) {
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
    <div className="cheatsheet-workspace">
      {/* 左側固定設定側邊欄 */}
      <aside className="cheatsheet-sidebar">
        <div className="cheatsheet-brand">
          <div className="cheatsheet-brand-icon">📄</div>
          <div>
            <h2 className="cheatsheet-brand-title">考前大抄生成器</h2>
            <p className="cheatsheet-brand-sub">
              濃縮講義為高密度 A4 考前急救單，附頁碼出處與考點加權。
            </p>
          </div>
        </div>

        <div>
          <label className="cheatsheet-field-label">課程資料夾範圍</label>
          <select
            className="cheatsheet-select"
            value={selectedCourseId}
            onChange={(e) => {
              setSelectedCourseId(e.target.value);
              setSelectedDocIds([]);
            }}
          >
            <option value="">全部課程講義</option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name || c.title}
              </option>
            ))}
          </select>
        </div>

        <div>
          <div className="cheatsheet-field-label">
            <span>指定講義（未勾選則涵蓋全部）</span>
            {selectedDocIds.length > 0 && (
              <button
                type="button"
                className="cheatsheet-clear-btn"
                onClick={() => setSelectedDocIds([])}
              >
                清除 ({selectedDocIds.length})
              </button>
            )}
          </div>
          <div className="doc-checklist-box">
            {loadingDocs && documents.length === 0 ? (
              <div className="doc-checklist-empty">載入講義清單中...</div>
            ) : filteredDocuments.length === 0 ? (
              <div className="doc-checklist-empty">尚無已完成解析的講義</div>
            ) : (
              filteredDocuments.map((doc) => {
                const checked = selectedDocIds.includes(doc.id);
                const displayName = doc.original_filename || doc.title || '未命名講義';
                const pageCount = doc.page_count || doc.pageCount;
                return (
                  <label
                    key={doc.id}
                    className={`doc-checklist-item ${checked ? 'checked' : ''}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleDocSelection(doc.id)}
                    />
                    <span className="doc-checklist-name" title={displayName}>
                      {displayName}
                    </span>
                    {pageCount ? <span className="doc-page-badge">{pageCount} 頁</span> : null}
                  </label>
                );
              })
            )}
          </div>
        </div>

        <div>
          <label className="cheatsheet-field-label">大抄側重模式</label>
          <div className="mode-card-list">
            {FOCUS_MODES.map((m) => {
              const active = focusMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setFocusMode(m.id)}
                  className={`mode-card ${active ? 'active' : ''}`}
                >
                  <div className="mode-card-title">
                    <span>{m.label}</span>
                    {active && <span className="mode-card-tag">已選取</span>}
                  </div>
                  <div className="mode-card-desc">{m.desc}</div>
                </button>
              );
            })}
          </div>
        </div>

        <label className="exam-priority-toggle">
          <input
            type="checkbox"
            checked={prioritizeExamHits}
            onChange={(e) => setPrioritizeExamHits(e.target.checked)}
          />
          <span>🔥 優先納入考古題高頻考點</span>
        </label>

        {/* 🔥 歷屆考點熱度分析 */}
        <div className="heatmap-control-card">
          <div className="heatmap-control-head">
            <span className="heatmap-control-title">🔥 歷屆考點熱度分析</span>
            <span className="heatmap-exam-count-pill">
              已偵測 {detectedExamCount} 份考卷
            </span>
          </div>
          <button
            type="button"
            disabled={scanningHeatmap}
            onClick={handleScanHeatmap}
            className="btn-heatmap-scan"
          >
            {scanningHeatmap ? '⏳ 正在比對考古題...' : '🔥 掃描／更新考點熱力圖'}
          </button>

          {heatmapData.hotspots.length > 0 && (
            <div className="heatmap-top5-list">
              {heatmapData.hotspots.slice(0, 5).map((spot, idx) => (
                <button
                  key={`${spot.documentId}-${spot.pageNumber}-${idx}`}
                  type="button"
                  onClick={() =>
                    handleOpenSourcePreview({
                      documentId: spot.documentId,
                      documentTitle: spot.documentTitle,
                      pageNumber: spot.pageNumber,
                      content: spot.snippet,
                    })
                  }
                  title={`點擊開啟 ${spot.documentTitle} 第 ${spot.pageNumber} 頁（曾出現在 ${spot.hitCount} 份歷屆考卷）`}
                  className="heatmap-top5-item"
                >
                  <span className="heatmap-top5-name">
                    📄 {spot.documentTitle} · p.{spot.pageNumber}
                  </span>
                  <span className="heatmap-top5-badge">🔥 考過 {spot.hitCount} 份</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div>
          <label className="cheatsheet-field-label">A4 排版欄數</label>
          <div className="segmented-control">
            <button
              type="button"
              onClick={() => setColumns(2)}
              className={`segmented-btn ${columns === 2 ? 'active' : ''}`}
            >
              雙欄標準 A4
            </button>
            <button
              type="button"
              onClick={() => setColumns(3)}
              className={`segmented-btn ${columns === 3 ? 'active' : ''}`}
            >
              三欄高密度 A4
            </button>
          </div>
        </div>

        <div className="cheatsheet-actions-stack">
          <button
            type="button"
            disabled={generating}
            onClick={() => handleGenerate(false)}
            className="btn-generate-primary"
          >
            {generating ? '⏳ AI 正在彙整大抄...' : '✨ AI 生成考前大抄'}
          </button>
          <button
            type="button"
            disabled={generating}
            onClick={() => handleGenerate(true)}
            className="btn-condense-secondary"
          >
            🗜️ 一鍵濃縮為單頁 A4
          </button>
        </div>

        {error && <div className="cheatsheet-error-box">{error}</div>}
      </aside>

      {/* 右側置中 A4 預覽工作台 */}
      <main className="cheatsheet-main">
        <div className="cheatsheet-toolbar">
          <div className="toolbar-left">
            <span className="zoom-label">縮放：</span>
            <div className="zoom-segmented">
              {[0.75, 1, 1.25].map((z) => (
                <button
                  key={z}
                  type="button"
                  onClick={() => setZoom(z)}
                  className={`zoom-btn ${zoom === z ? 'active' : ''}`}
                >
                  {Math.round(z * 100)}%
                </button>
              ))}
            </div>
            {cheatSheet && !loading && (
              <span
                data-testid="a4-fit-indicator"
                className={`a4-fit-pill ${fitsOnOnePage ? 'ok' : canShrinkToOnePage ? 'warn' : 'over'}`}
                title="以 A4（210mm × 297mm）計算目前內容的高度"
              >
                {fitsOnOnePage
                  ? '📏 剛好一張 A4'
                  : canShrinkToOnePage
                    ? `📏 約 ${pageFill.toFixed(1)} 頁，下載時自動縮成一張 A4`
                    : `📏 約 ${Math.ceil(pageFill)} 頁 A4，建議按「一鍵濃縮」`}
              </span>
            )}
            {toast && <span className="cheatsheet-toast">✓ {toast}</span>}
          </div>

          <div className="toolbar-actions">
            {cheatSheet && (
              <>
                {editMode && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleSaveEdits}
                    className="toolbar-btn success"
                  >
                    {saving ? '儲存中...' : '💾 儲存修改'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setEditMode((v) => !v)}
                  className={`toolbar-btn ${editMode ? 'active' : ''}`}
                >
                  {editMode ? '完成編輯' : '✏️ 編輯／精簡模式'}
                </button>
                <button
                  type="button"
                  disabled={exporting}
                  onClick={handleDownloadPdf}
                  className="toolbar-btn"
                >
                  {exporting ? '匯出中...' : '⬇️ 下載 A4 PDF'}
                </button>
                <button
                  type="button"
                  disabled={importingNotebook}
                  onClick={handleImportToNotebook}
                  className="toolbar-btn primary"
                >
                  {importingNotebook ? '匯入中...' : '✍️ 匯入 GoodNotes 手寫筆記本'}
                </button>
              </>
            )}
          </div>
        </div>

        {/* 🔥 可收合考點熱力圖總覽條（Visual Heatmap Strip） */}
        {heatmapData.hotspots.length > 0 && (
          <div className="heatmap-strip-bar">
            <div className="heatmap-strip-header">
              <button
                type="button"
                onClick={() => setHeatmapStripOpen((v) => !v)}
                className="heatmap-strip-toggle"
              >
                <span>{heatmapStripOpen ? '▼' : '▶'}</span>
                <span>🔥 考點頁碼熱力分布（共 {heatmapData.hotspots.length} 個高頻頁碼）</span>
              </button>
              <span className="zoom-label">點擊頁碼預覽原文，或一鍵納入大抄範圍</span>
            </div>

            {heatmapStripOpen && (
              <div className="heatmap-strip-list">
                {heatmapData.hotspots.map((spot, idx) => {
                  const heatClass =
                    spot.hitCount >= 3 ? 'heat-3' : spot.hitCount === 2 ? 'heat-2' : 'heat-1';
                  const isIncluded = selectedDocIds.includes(spot.documentId);
                  return (
                    <div
                      key={`${spot.documentId}-${spot.pageNumber}-strip-${idx}`}
                      className={`heatmap-tile ${heatClass}`}
                      title={`曾出現在 ${spot.hitCount} 份歷屆考卷中（同份考卷重複題型已去重）：${spot.snippet || ''}`}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          handleOpenSourcePreview({
                            documentId: spot.documentId,
                            documentTitle: spot.documentTitle,
                            pageNumber: spot.pageNumber,
                            content: spot.snippet,
                          })
                        }
                        className="heatmap-tile-preview"
                      >
                        {spot.documentTitle} · p.{spot.pageNumber} ({spot.hitCount}份)
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleDocSelection(spot.documentId)}
                        className={`heatmap-tile-include ${isIncluded ? 'selected' : ''}`}
                      >
                        {isIncluded ? '✓ 已選' : '+ 納入'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        <div className="cheatsheet-canvas-scroll">
          <div
            className="a4-scale-wrapper"
            style={{
              transform: `scale(${zoom})`,
              transformOrigin: 'top center',
              marginBottom: `${(zoom - 1) * 1123}px`,
            }}
          >
            <div ref={paperRef} className="a4-paper-sheet">
              {loading ? (
                <div className="a4-empty-center">
                  <div className="a4-empty-desc">⏳ 正在載入考前大抄...</div>
                </div>
              ) : !cheatSheet ? (
                <>
                  <header className="a4-header">
                    <div>
                      <h1 className="a4-title">考前急救大抄（A4 預覽）</h1>
                      <p className="a4-subtitle">高密度重點公式、考點加權與精準頁碼索引</p>
                    </div>
                    <div className="a4-meta-badges">
                      <span className="a4-meta-pill">{selectedCourseName}</span>
                      <span className="a4-meta-pill mode">{activeModeLabel}</span>
                      <span className="a4-meta-pill">
                        {new Date().toLocaleDateString('zh-TW')}
                      </span>
                    </div>
                  </header>

                  <div className="a4-empty-center">
                    <div className="a4-empty-box">
                      <div className="a4-empty-icon">📄</div>
                      <h3 className="a4-empty-title">尚未生成考前大抄</h3>
                      <p className="a4-empty-desc">
                        從左側選擇講義並點擊「✨ AI 生成考前大抄」，系統將自動為您整理雙欄／三欄重點與頁碼索引。
                      </p>
                    </div>
                  </div>

                  <footer className="a4-footer-muted">
                    <span>A4 列印標準尺寸（210mm × 297mm）</span>
                    <span>支援 LaTeX 數學公式與一鍵匯出 PDF</span>
                  </footer>
                </>
              ) : (
                <>
                  <div>
                    <header className="a4-header">
                      <div style={{ flex: 1, minWidth: 0 }}>
                        {editMode ? (
                          <input
                            type="text"
                            value={cheatSheet.title || ''}
                            onChange={(e) =>
                              setCheatSheet({ ...cheatSheet, title: e.target.value })
                            }
                            className="a4-edit-input"
                            style={{ fontSize: '20px', fontWeight: 800 }}
                          />
                        ) : (
                          <h1 className="a4-title">{cheatSheet.title || '考前大抄'}</h1>
                        )}
                        {editMode ? (
                          <input
                            type="text"
                            value={cheatSheet.subtitle || ''}
                            onChange={(e) =>
                              setCheatSheet({ ...cheatSheet, subtitle: e.target.value })
                            }
                            className="a4-edit-input"
                            style={{ marginTop: '4px' }}
                          />
                        ) : (
                          <p className="a4-subtitle">
                            {cheatSheet.subtitle || '核心公式與考點速查'}
                          </p>
                        )}
                      </div>

                      <div className="a4-meta-badges">
                        <span className="a4-meta-pill">{selectedCourseName}</span>
                        <span className="a4-meta-pill mode">{activeModeLabel}</span>
                        <span className="a4-meta-pill">
                          {new Date(cheatSheet.updatedAt || Date.now()).toLocaleDateString('zh-TW')}
                        </span>
                      </div>
                    </header>

                    <div className="a4-sections">
                      {(cheatSheet.sections || []).map((section, secIdx) => (
                        <section key={`${section.heading}-${secIdx}`}>
                          <h2 className="a4-section-heading">
                            <MarkdownRenderer content={section.heading || ''} inline />
                          </h2>
                          <div className={columns === 3 ? 'a4-grid-3' : 'a4-grid-2'}>
                            {(section.items || []).map((item, itemIdx) => (
                              <div
                                key={`${item.concept}-${itemIdx}`}
                                className={`a4-card ${Number(item.examHitCount) > 0 ? 'hot' : ''}`}
                              >
                                <div className="a4-card-top">
                                  <div className="a4-card-concept">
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
                                        className="a4-edit-input"
                                      />
                                    ) : (
                                      <MarkdownRenderer content={item.concept || ''} inline />
                                    )}
                                  </div>
                                  <div className="a4-card-badges">
                                    {Number(item.examHitCount) > 0 && (
                                      <span
                                        className="a4-hit-pill"
                                        title={`曾出現在 ${item.examHitCount} 份歷屆考卷中（同份考卷重複題型已去重）`}
                                      >
                                        🔥 考過 {item.examHitCount} 次
                                      </span>
                                    )}
                                    {item.documentTitle && (
                                      <button
                                        type="button"
                                        onClick={() => handleOpenSourcePreview(item)}
                                        title="點擊開啟對應講義頁碼"
                                        className="a4-source-pill"
                                      >
                                        📄 {item.documentTitle} · p.{item.pageNumber || 1}
                                      </button>
                                    )}
                                    {editMode && (
                                      <button
                                        type="button"
                                        onClick={() => deleteSectionItem(secIdx, itemIdx)}
                                        title="刪除此卡片"
                                        className="a4-delete-pill"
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
                                    className="a4-edit-textarea"
                                  />
                                ) : (
                                  <div className="cheatsheet-markdown">
                                    <MarkdownRenderer content={item.content || ''} />
                                  </div>
                                )}

                                {(item.tip || editMode) && (
                                  <div className="a4-card-tip">
                                    {editMode ? (
                                      <input
                                        type="text"
                                        placeholder="速記口訣或陷阱..."
                                        value={item.tip || ''}
                                        onChange={(e) =>
                                          updateSectionItem(secIdx, itemIdx, 'tip', e.target.value)
                                        }
                                        className="a4-edit-input"
                                      />
                                    ) : (
                                      <>
                                        💡 <MarkdownRenderer content={item.tip || ''} inline />
                                      </>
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

                  {sourceIndexList.length > 0 && (
                    <footer className="a4-footer">
                      <div style={{ fontWeight: 700, color: '#1e293b' }}>
                        📚 本頁大抄來源索引（Source Index）
                      </div>
                      <div className="a4-source-index-list">
                        {sourceIndexList.map((src) => (
                          <span key={src.documentId || src.title}>
                            <strong style={{ color: '#0f172a' }}>{src.title}</strong>：p.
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

      {previewState && (
        <RightPreviewDrawer previewState={previewState} onClose={() => setPreviewState(null)} />
      )}
    </div>
  );
}
