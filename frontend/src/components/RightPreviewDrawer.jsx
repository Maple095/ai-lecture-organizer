import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { apiFetch, getDocumentActionUrl, isVideoDocument } from '../utils/api';
import { readStoredAiSettings } from './AiSettingsModal';
import PageThumbnailPreview from './PageThumbnailPreview';

export function formatSecondsToTimestamp(sec) {
  const total = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/**
 * 清理 PDF 擷取產生的破碎裝飾符號與不自然硬斷行，保留 [第 X 頁] 等標記
 */
export function formatSourceSnippet(rawText) {
  if (!rawText || typeof rawText !== 'string') return '';
  const cleaned = rawText
    .replace(/\r\n/g, '\n')
    .replace(/[\u2500-\u257F\uFE37\uFE38︷︸╭╰╮╯]+/g, ' ')
    .replace(/[ \t]+/g, ' ');

  const lines = cleaned.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return '';

  const endPunctRe = /[。！？：；.!?:]$/;
  const listOrMarkerStartRe = /^(?:[-•*●▪]|\[第\s*\d+\s*頁\]|\[投影片\s*\d+\]|\d+[.)、]|[一二三四五六七八九十]+、|#)/;
  const markerOnlyRe = /^\[(?:第\s*\d+\s*頁|投影片\s*\d+)\]$/;

  let result = lines[0];
  for (let i = 1; i < lines.length; i++) {
    const prev = lines[i - 1];
    const curr = lines[i];
    if (endPunctRe.test(prev) || markerOnlyRe.test(prev) || listOrMarkerStartRe.test(curr)) {
      result += `\n${curr}`;
    } else {
      const prevLast = prev.slice(-1);
      const currFirst = curr.slice(0, 1);
      const bothCjk = /[\u4e00-\u9fa5]/.test(prevLast) && /[\u4e00-\u9fa5]/.test(currFirst);
      result += bothCjk ? curr : ` ${curr}`;
    }
  }
  return result.trim();
}

function extractHighlightTerms(queryText) {
  if (!queryText || typeof queryText !== 'string') return [];
  const rawTerms = queryText
    .replace(/[？?！!。，,、；;：:（）()「」『』]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !/^(什麼|為何|如何|請問|解釋|說明|告訴我)$/.test(t));

  return Array.from(new Set(rawTerms)).slice(0, 8);
}

function renderHighlightedSnippet(text, queryText) {
  if (!text) return null;
  const terms = extractHighlightTerms(queryText);
  if (terms.length === 0) return text;

  const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const regex = new RegExp(`(${escaped.join('|')})`, 'gi');
  const parts = text.split(regex);

  return parts.map((part, idx) => {
    if (idx % 2 === 1) {
      return (
        <mark
          key={idx}
          style={{
            backgroundColor: 'rgba(250, 204, 21, 0.35)',
            color: 'inherit',
            padding: '0 2px',
            borderRadius: '3px',
          }}
        >
          {part}
        </mark>
      );
    }
    return part;
  });
}

export default function RightPreviewDrawer({ previewState, onClose }) {
  const [startSeconds, setStartSeconds] = useState(0);
  const [transcriptSegments, setTranscriptSegments] = useState([]);
  const [loadingTranscript, setLoadingTranscript] = useState(false);
  const [drawerTab, setDrawerTab] = useState('preview'); // 'preview' | 'heatmap'
  const [heatmapChunks, setHeatmapChunks] = useState([]);
  const [loadingHeatmap, setLoadingHeatmap] = useState(false);
  const [analyzingHeatmap, setAnalyzingHeatmap] = useState(false);
  const [heatmapNotice, setHeatmapNotice] = useState('');
  const [heatmapError, setHeatmapError] = useState('');
  const [predictions, setPredictions] = useState([]);
  const [predicting, setPredicting] = useState(false);
  const [predictError, setPredictError] = useState('');
  const [showRawSnippet, setShowRawSnippet] = useState(false);
  const [heatmapFilter, setHeatmapFilter] = useState('all'); // 'all' | 'hits'
  const [expandedPageText, setExpandedPageText] = useState({});
  const [overridePageNum, setOverridePageNum] = useState(null);
  const videoRef = useRef(null);

  const documentId = previewState?.documentId;
  const filename = previewState?.filename;
  const fileExtension = previewState?.fileExtension;
  const pageNumber = previewState?.pageNumber;
  const snippet = previewState?.snippet;
  const sourceLocation = previewState?.sourceLocation;
  const requestedStart = previewState?.startSeconds ?? sourceLocation?.startSeconds ?? 0;
  const seekToken = previewState?.seekToken ?? 0;

  const isVideo = isVideoDocument({
    file_extension: fileExtension,
    mime_type: previewState?.mimeType,
  });

  useEffect(() => {
    setStartSeconds(Math.max(0, Math.floor(Number(requestedStart) || 0)));
  }, [documentId, requestedStart, seekToken]);

  const loadHeatmap = useCallback(async () => {
    if (!documentId) return;
    try {
      setLoadingHeatmap(true);
      setHeatmapError('');
      const res = await apiFetch(`/api/analytics/heatmap/document/${documentId}`);
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || '無法載入考點熱力圖');
      }
      setHeatmapChunks(json.data?.chunks || []);
    } catch (err) {
      setHeatmapError(err.message);
    } finally {
      setLoadingHeatmap(false);
    }
  }, [documentId]);

  useEffect(() => {
    setPredictions([]);
    setPredictError('');
    setHeatmapNotice('');
    setShowRawSnippet(false);
    setExpandedPageText({});
    if (drawerTab === 'heatmap' && documentId) {
      loadHeatmap();
    }
  }, [documentId, drawerTab, loadHeatmap]);

  useEffect(() => {
    setOverridePageNum(null);
  }, [documentId, pageNumber]);

  // 依頁碼聚合熱力圖資料
  const heatmapPages = useMemo(() => {
    const pageMap = new Map();
    for (const chunk of heatmapChunks) {
      const pNum = Math.max(1, Number(chunk.page_number) || 1);
      if (!pageMap.has(pNum)) {
        pageMap.set(pNum, {
          pageNumber: pNum,
          totalHits: 0,
          matchedExams: new Set(),
          chunks: [],
        });
      }
      const entry = pageMap.get(pNum);
      const titles = Array.isArray(chunk.matched_exam_titles) ? chunk.matched_exam_titles : [];
      titles.forEach((t) => entry.matchedExams.add(t));
      entry.maxChunkHits = Math.max(entry.maxChunkHits || 0, Number(chunk.exam_hit_count || 0));
      entry.totalHits = entry.matchedExams.size > 0 ? entry.matchedExams.size : entry.maxChunkHits;
      entry.chunks.push(chunk);
    }
    return Array.from(pageMap.values())
      .sort((a, b) => a.pageNumber - b.pageNumber)
      .map((p) => ({
        ...p,
        matchedExams: Array.from(p.matchedExams),
      }));
  }, [heatmapChunks]);

  const displayedHeatmapPages = useMemo(() => {
    if (heatmapFilter === 'hits') {
      return heatmapPages.filter((p) => p.totalHits > 0);
    }
    return heatmapPages;
  }, [heatmapPages, heatmapFilter]);

  async function handleAnalyzeHeatmap() {
    try {
      setAnalyzingHeatmap(true);
      setHeatmapError('');
      setHeatmapNotice('');
      const res = await apiFetch('/api/analytics/heatmap/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courseId: previewState?.courseId || null }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || '考古題比對失敗');
      }
      const d = json.data || {};
      setHeatmapNotice(`已比對 ${d.totalExamDocs || 0} 份考古題（共 ${d.totalQuestions || 0} 題）`);
      await loadHeatmap();
    } catch (err) {
      setHeatmapError(err.message);
    } finally {
      setAnalyzingHeatmap(false);
    }
  }

  async function handlePredictQuestions() {
    try {
      setPredicting(true);
      setPredictError('');
      const aiSettings = readStoredAiSettings();
      const res = await apiFetch('/api/analytics/heatmap/predict', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          courseId: previewState?.courseId || null,
          apiKey: aiSettings.apiKey || undefined,
          baseUrl: aiSettings.baseUrl || undefined,
          model: aiSettings.model || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || 'AI 預測新考題失敗');
      }
      setPredictions(json.data?.predictions || []);
    } catch (err) {
      setPredictError(err.message);
    } finally {
      setPredicting(false);
    }
  }

  // 本機影片精準跳轉秒數
  useEffect(() => {
    if (!isVideo || !videoRef.current) return;
    if (startSeconds >= 0) {
      try {
        videoRef.current.currentTime = startSeconds;
        if (seekToken > 0) {
          videoRef.current.play().catch(() => {});
        }
      } catch {
        // ignore seek error before metadata loads
      }
    }
  }, [isVideo, startSeconds, seekToken]);

  // 載入影片逐字稿段落
  useEffect(() => {
    if (!isVideo || !documentId) {
      setTranscriptSegments([]);
      return;
    }

    if (Array.isArray(previewState?.transcriptSegments) && previewState.transcriptSegments.length > 0) {
      setTranscriptSegments(previewState.transcriptSegments);
      return;
    }

    let cancelled = false;
    async function loadChunks() {
      try {
        setLoadingTranscript(true);
        const res = await apiFetch(`/api/documents/${documentId}/chunks`);
        if (res.ok) {
          const json = await res.json();
          if (!cancelled && json.success) {
            const items = json.data?.items || json.data || [];
            setTranscriptSegments(Array.isArray(items) ? items : []);
          }
        }
      } catch {
        // ignore missing chunks endpoint
      } finally {
        if (!cancelled) setLoadingTranscript(false);
      }
    }
    loadChunks();
    return () => { cancelled = true; };
  }, [isVideo, documentId, previewState?.transcriptSegments]);

  if (!previewState) return null;

  const pageNum = overridePageNum ?? pageNumber ?? sourceLocation?.pageNumber ?? sourceLocation?.slideNumber ?? null;
  const isPptx = fileExtension === '.pptx' || sourceLocation?.type === 'pptx';
  const basePreviewUrl = getDocumentActionUrl(documentId, 'preview');
  const targetUrl = pageNum
    ? `${basePreviewUrl}${isPptx ? `#slide-${pageNum}` : `#page=${pageNum}`}`
    : basePreviewUrl;

  function handleJumpToHeatmapPage(targetPage) {
    setOverridePageNum(targetPage);
    setDrawerTab('preview');
  }

  function handleJumpToSeconds(sec) {
    const clean = Math.max(0, Math.floor(Number(sec) || 0));
    setStartSeconds(clean);
    if (videoRef.current) {
      videoRef.current.currentTime = clean;
      videoRef.current.play().catch(() => {});
    }
  }

  return (
    <aside className="workspace-right">
      <div style={{
        padding: '0.85rem 1rem',
        borderBottom: '1px solid var(--border-color)',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: '0.5rem',
      }}>
        <div style={{ minWidth: 0 }}>
          <div style={{
            fontSize: '0.88rem',
            fontWeight: 700,
            color: 'var(--text-main)',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }} title={filename}>
            {isVideo ? '🎬' : '📖'} {filename || '講義原文預覽'}
          </div>
          {isVideo && startSeconds > 0 ? (
            <span style={{
              display: 'inline-block',
              marginTop: '0.2rem',
              fontSize: '0.72rem',
              fontWeight: 600,
              padding: '0.1rem 0.45rem',
              borderRadius: '9999px',
              backgroundColor: 'var(--primary-light)',
              color: 'var(--primary)',
            }}>
              ▶ 跳轉播放：{formatSecondsToTimestamp(startSeconds)}
            </span>
          ) : pageNum ? (
            <span style={{
              display: 'inline-block',
              marginTop: '0.2rem',
              fontSize: '0.72rem',
              fontWeight: 600,
              padding: '0.1rem 0.45rem',
              borderRadius: '9999px',
              backgroundColor: 'var(--primary-light)',
              color: 'var(--primary)',
            }}>
              定位至第 {pageNum} {isPptx ? '張投影片' : '頁'}
            </span>
          ) : null}
        </div>

        <div style={{ display: 'flex', gap: '0.35rem', flexShrink: 0, alignItems: 'center' }}>
          <a
            href={targetUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="secondary"
            style={{
              padding: '0.3rem 0.55rem',
              borderRadius: '6px',
              border: '1px solid var(--border-color)',
              fontSize: '0.75rem',
              fontWeight: 600,
              textDecoration: 'none',
              color: 'var(--primary)',
              backgroundColor: 'var(--surface-muted)',
            }}
            title="在新分頁開啟"
          >
            ↗ 新分頁
          </a>
          <button
            type="button"
            className="secondary"
            onClick={onClose}
            style={{ padding: '0.28rem 0.55rem', fontSize: '0.8rem' }}
            title="關閉預覽面板"
          >
            ✕
          </button>
        </div>
      </div>

      {/* 預覽 / 考點熱力圖切換列 */}
      <div style={{
        padding: '0.45rem 1rem',
        borderBottom: '1px solid var(--border-color)',
        backgroundColor: 'var(--surface-muted)',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: '0.4rem',
        flexWrap: 'wrap',
      }}>
        <div style={{ display: 'inline-flex', gap: '0.35rem' }}>
          <button
            type="button"
            onClick={() => setDrawerTab('preview')}
            style={{
              fontSize: '0.75rem',
              padding: '0.28rem 0.6rem',
              borderRadius: '6px',
              fontWeight: drawerTab === 'preview' ? 700 : 500,
              backgroundColor: drawerTab === 'preview' ? 'var(--primary-light)' : 'transparent',
              color: drawerTab === 'preview' ? 'var(--primary)' : 'var(--text-muted)',
              border: drawerTab === 'preview' ? '1px solid var(--primary-border)' : '1px solid transparent',
              cursor: 'pointer',
            }}
          >
            📖 原文預覽
          </button>
          <button
            type="button"
            onClick={() => setDrawerTab('heatmap')}
            style={{
              fontSize: '0.75rem',
              padding: '0.28rem 0.6rem',
              borderRadius: '6px',
              fontWeight: drawerTab === 'heatmap' ? 700 : 500,
              backgroundColor: drawerTab === 'heatmap' ? 'var(--warning-bg)' : 'transparent',
              color: drawerTab === 'heatmap' ? 'var(--warning)' : 'var(--text-muted)',
              border: drawerTab === 'heatmap' ? '1px solid var(--warning)' : '1px solid transparent',
              cursor: 'pointer',
            }}
          >
            🔥 考點熱力圖
          </button>
        </div>

        {drawerTab === 'heatmap' && (
          <button
            type="button"
            className="secondary"
            onClick={handleAnalyzeHeatmap}
            disabled={analyzingHeatmap}
            style={{ fontSize: '0.72rem', padding: '0.25rem 0.55rem' }}
          >
            {analyzingHeatmap ? '比對中...' : '🔄 重新比對考古題'}
          </button>
        )}
      </div>

      {drawerTab === 'heatmap' ? (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, overflowY: 'auto', padding: '0.75rem 1rem', gap: '0.75rem' }}>
          {heatmapNotice && (
            <div style={{
              fontSize: '0.76rem',
              padding: '0.45rem 0.65rem',
              borderRadius: '8px',
              backgroundColor: 'var(--success-bg)',
              color: 'var(--success)',
              border: '1px solid var(--success)',
            }}>
              ✓ {heatmapNotice}
            </div>
          )}

          {heatmapError && (
            <div style={{
              fontSize: '0.76rem',
              padding: '0.45rem 0.65rem',
              borderRadius: '8px',
              backgroundColor: 'var(--danger-bg)',
              color: 'var(--danger)',
              border: '1px solid var(--danger)',
            }}>
              {heatmapError}
            </div>
          )}

          {loadingHeatmap ? (
            <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)', padding: '1rem 0', textAlign: 'center' }}>
              正在載入考點熱力圖...
            </div>
          ) : heatmapPages.length === 0 ? (
            <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', padding: '1rem 0', textAlign: 'center' }}>
              尚無切片資料，請確認講義已解析完成。
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              {/* 快速篩選切換按鈕 */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.4rem', flexWrap: 'wrap' }}>
                <div style={{ display: 'inline-flex', gap: '0.35rem' }}>
                  <button
                    type="button"
                    onClick={() => setHeatmapFilter('all')}
                    style={{
                      fontSize: '0.72rem',
                      padding: '0.24rem 0.55rem',
                      borderRadius: '6px',
                      fontWeight: heatmapFilter === 'all' ? 700 : 500,
                      backgroundColor: heatmapFilter === 'all' ? 'var(--primary-light)' : 'var(--surface-muted)',
                      color: heatmapFilter === 'all' ? 'var(--primary)' : 'var(--text-muted)',
                      border: heatmapFilter === 'all' ? '1px solid var(--primary-border)' : '1px solid var(--border-color)',
                      cursor: 'pointer',
                    }}
                  >
                    全部頁面 ({heatmapPages.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setHeatmapFilter('hits')}
                    style={{
                      fontSize: '0.72rem',
                      padding: '0.24rem 0.55rem',
                      borderRadius: '6px',
                      fontWeight: heatmapFilter === 'hits' ? 700 : 500,
                      backgroundColor: heatmapFilter === 'hits' ? 'var(--warning-bg)' : 'var(--surface-muted)',
                      color: heatmapFilter === 'hits' ? 'var(--warning)' : 'var(--text-muted)',
                      border: heatmapFilter === 'hits' ? '1px solid var(--warning)' : '1px solid var(--border-color)',
                      cursor: 'pointer',
                    }}
                  >
                    🔥 僅顯示命中考點頁面 ({heatmapPages.filter((p) => p.totalHits > 0).length})
                  </button>
                </div>
              </div>

              {displayedHeatmapPages.length === 0 ? (
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', padding: '1rem 0', textAlign: 'center' }}>
                  此講義目前尚無被考古題命中的頁面，請先標記考古題並點擊上方「🔄 重新比對考古題」。
                </div>
              ) : (
                displayedHeatmapPages.map((pageGroup) => {
                  const hits = pageGroup.totalHits;
                  const isHigh = hits >= 2;
                  const isMedium = hits === 1;
                  const isTextOpen = Boolean(expandedPageText[pageGroup.pageNumber]);
                  const combinedText = pageGroup.chunks.map((c) => formatSourceSnippet(c.content)).join('\n\n');

                  return (
                    <div
                      key={pageGroup.pageNumber}
                      style={{
                        position: 'relative',
                        padding: '0.65rem',
                        borderRadius: '10px',
                        border: isHigh
                          ? '2px solid #f43f5e'
                          : isMedium
                            ? '1.5px solid rgba(251, 191, 36, 0.75)'
                            : '1px solid var(--border-color)',
                        boxShadow: isHigh ? '0 0 0 3px rgba(244, 63, 94, 0.2)' : 'none',
                        backgroundColor: isHigh
                          ? 'rgba(244, 63, 94, 0.06)'
                          : isMedium
                            ? 'rgba(251, 191, 36, 0.06)'
                            : 'var(--surface-muted)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '0.5rem',
                      }}
                    >
                      {/* 頁碼與右上角熱度浮動徽章 */}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.4rem' }}>
                        <span style={{ fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-main)' }}>
                          第 {pageGroup.pageNumber} 頁
                        </span>
                        {isHigh ? (
                          <span
                            title={`曾出現在 ${hits} 份歷屆考卷中（同份考卷重複題型已去重）`}
                            style={{
                              fontSize: '0.7rem',
                              fontWeight: 700,
                              padding: '0.14rem 0.55rem',
                              borderRadius: '9999px',
                              backgroundColor: 'rgba(244, 63, 94, 0.16)',
                              color: '#f43f5e',
                              border: '1px solid rgba(244, 63, 94, 0.45)',
                            }}
                          >
                            🔥 高頻考點（考過 {hits} 次）
                          </span>
                        ) : isMedium ? (
                          <span
                            title="曾出現在 1 份歷屆考卷中（同份考卷重複題型已去重）"
                            style={{
                              fontSize: '0.7rem',
                              fontWeight: 700,
                              padding: '0.14rem 0.55rem',
                              borderRadius: '9999px',
                              backgroundColor: 'rgba(234, 179, 8, 0.18)',
                              color: '#ca8a04',
                              border: '1px solid rgba(234, 179, 8, 0.5)',
                            }}
                          >
                            ⚡ 考過 1 次
                          </span>
                        ) : (
                          <span style={{
                            fontSize: '0.68rem',
                            padding: '0.12rem 0.5rem',
                            borderRadius: '9999px',
                            backgroundColor: 'var(--surface-color)',
                            color: 'var(--text-muted)',
                            border: '1px solid var(--border-color)',
                          }}>
                            未考過
                          </span>
                        )}
                      </div>

                      {/* 真實頁面縮圖預覽（點擊跳轉至該頁大圖） */}
                      <PageThumbnailPreview
                        documentId={documentId}
                        fileExtension={fileExtension}
                        mimeType={previewState?.mimeType}
                        pageNumber={pageGroup.pageNumber}
                        previewText={combinedText}
                        onClick={() => handleJumpToHeatmapPage(pageGroup.pageNumber)}
                      />

                      {/* 命中考古題出處小標籤 */}
                      {pageGroup.matchedExams.length > 0 && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem' }}>
                          {pageGroup.matchedExams.map((title, tIdx) => (
                            <span
                              key={tIdx}
                              style={{
                                fontSize: '0.69rem',
                                padding: '0.12rem 0.45rem',
                                borderRadius: '6px',
                                backgroundColor: 'var(--surface-color)',
                                color: 'var(--text-main)',
                                border: '1px solid var(--border-color)',
                              }}
                            >
                              📄 {title}
                            </span>
                          ))}
                        </div>
                      )}

                      {/* 卡片底部操作列：折疊查看解析文字 + 跳轉大圖 */}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.4rem' }}>
                        <button
                          type="button"
                          onClick={() => setExpandedPageText((prev) => ({
                            ...prev,
                            [pageGroup.pageNumber]: !prev[pageGroup.pageNumber],
                          }))}
                          style={{
                            fontSize: '0.7rem',
                            padding: '0.18rem 0.5rem',
                            borderRadius: '6px',
                            backgroundColor: 'var(--surface-color)',
                            color: 'var(--text-muted)',
                            border: '1px solid var(--border-color)',
                            cursor: 'pointer',
                          }}
                        >
                          {isTextOpen ? '▲ 收合解析文字' : '▼ 查看解析文字'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleJumpToHeatmapPage(pageGroup.pageNumber)}
                          style={{
                            fontSize: '0.7rem',
                            padding: '0.18rem 0.5rem',
                            borderRadius: '6px',
                            backgroundColor: 'var(--primary-light)',
                            color: 'var(--primary)',
                            border: '1px solid var(--primary-border)',
                            cursor: 'pointer',
                            fontWeight: 600,
                          }}
                        >
                          📖 檢視第 {pageGroup.pageNumber} 頁大圖
                        </button>
                      </div>

                      {isTextOpen && (
                        <div style={{
                          fontSize: '0.76rem',
                          lineHeight: 1.6,
                          color: 'var(--text-main)',
                          backgroundColor: 'var(--surface-color)',
                          border: '1px solid var(--border-color)',
                          borderRadius: '8px',
                          padding: '0.55rem 0.7rem',
                          whiteSpace: 'pre-wrap',
                          maxHeight: '180px',
                          overflowY: 'auto',
                        }}>
                          {combinedText}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* 底部 AI 預測未考新題 */}
          <div style={{ borderTop: '1px solid var(--border-color)', paddingTop: '0.75rem', marginTop: '0.25rem' }}>
            <button
              type="button"
              className="primary"
              onClick={handlePredictQuestions}
              disabled={predicting}
              style={{ width: '100%', fontSize: '0.82rem', padding: '0.5rem 0.75rem' }}
            >
              {predicting ? '🔮 AI 分析冷門段落中...' : '🔮 AI 預測未考新題'}
            </button>

            {predictError && (
              <div style={{
                marginTop: '0.5rem',
                fontSize: '0.76rem',
                padding: '0.45rem 0.65rem',
                borderRadius: '8px',
                backgroundColor: 'var(--danger-bg)',
                color: 'var(--danger)',
              }}>
                {predictError}
              </div>
            )}

            {predictions.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem', marginTop: '0.65rem' }}>
                <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--primary)' }}>
                  🎯 今年高機率預測新考題（{predictions.length} 題）
                </div>
                {predictions.map((p, idx) => (
                  <div
                    key={idx}
                    style={{
                      padding: '0.65rem 0.75rem',
                      borderRadius: '8px',
                      backgroundColor: 'var(--surface-color)',
                      border: '1px solid var(--primary-border)',
                    }}
                  >
                    <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-main)', marginBottom: '0.3rem' }}>
                      Q{idx + 1}. {p.question}
                    </div>
                    {(p.sourceDocTitle || p.pageNumber) && (
                      <div style={{ fontSize: '0.72rem', color: 'var(--primary)', marginBottom: '0.3rem' }}>
                        📖 {p.sourceDocTitle || filename}{p.pageNumber ? ` (第 ${p.pageNumber} 頁)` : ''}
                        {p.reason ? ` · ${p.reason}` : ''}
                      </div>
                    )}
                    {p.answer && (
                      <div style={{ fontSize: '0.78rem', color: 'var(--success)', fontWeight: 600, marginBottom: '0.2rem' }}>
                        答案：{p.answer}
                      </div>
                    )}
                    {p.explanation && (
                      <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', lineHeight: 1.45 }}>
                        詳解：{p.explanation}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
          {snippet && (
            <div style={{
              padding: '0.75rem 1rem',
              borderBottom: '1px solid var(--border-color)',
              backgroundColor: 'var(--surface-muted)',
              maxHeight: '210px',
              overflowY: 'auto',
            }}>
              <div style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.5rem',
                marginBottom: '0.45rem',
                flexWrap: 'wrap',
              }}>
                <span style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--primary)' }}>
                  📌 引用來源原文段落
                </span>
                <button
                  type="button"
                  onClick={() => setShowRawSnippet((prev) => !prev)}
                  style={{
                    fontSize: '0.7rem',
                    padding: '0.15rem 0.5rem',
                    borderRadius: '6px',
                    border: '1px solid var(--border-color)',
                    backgroundColor: 'var(--surface-color)',
                    color: 'var(--text-muted)',
                    cursor: 'pointer',
                  }}
                >
                  {showRawSnippet ? '✨ 顯示整理後段落' : '📄 顯示原始擷取文字'}
                </button>
              </div>
              <div
                className="border-l-4 border-indigo-500 leading-relaxed"
                style={{
                  fontSize: '0.84rem',
                  lineHeight: 1.72,
                  color: 'var(--text-main)',
                  backgroundColor: 'var(--surface-color)',
                  borderTop: '1px solid var(--border-color)',
                  borderRight: '1px solid var(--border-color)',
                  borderBottom: '1px solid var(--border-color)',
                  borderLeft: '4px solid #6366f1',
                  borderRadius: '8px',
                  padding: '0.7rem 0.9rem',
                  whiteSpace: 'pre-wrap',
                }}
              >
                {showRawSnippet
                  ? snippet
                  : renderHighlightedSnippet(formatSourceSnippet(snippet), previewState?.highlightQuery)}
              </div>
            </div>
          )}

      {isVideo ? (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' }}>
          {/* 頂部影片播放器 */}
          <div style={{ padding: '0.75rem 1rem', borderBottom: '1px solid var(--border-color)', backgroundColor: 'var(--surface-muted)' }}>
            <video
              ref={videoRef}
              controls
              src={basePreviewUrl}
              onLoadedMetadata={() => {
                if (videoRef.current && startSeconds > 0) {
                  videoRef.current.currentTime = startSeconds;
                }
              }}
              style={{ width: '100%', borderRadius: '8px', backgroundColor: '#000', maxHeight: '240px' }}
            />
          </div>

          {/* 完整逐字稿段落列表 */}
          <div style={{ flex: 1, overflowY: 'auto', padding: '0.75rem 1rem' }}>
            <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: '0.5rem' }}>
              📝 影片逐字稿段落（點擊時間戳記可跳轉播放）
            </div>
            {loadingTranscript ? (
              <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', padding: '1rem 0' }}>
                載入逐字稿中...
              </div>
            ) : transcriptSegments.length === 0 ? (
              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', padding: '0.75rem 0' }}>
                暫無逐字稿段落列表，您仍可直接觀看影片或點擊 AI 回答中的時間戳記膠囊跳轉。
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                {transcriptSegments.map((seg, idx) => {
                  const sec = seg.startSeconds ?? seg.source_location?.startSeconds ?? 0;
                  const label = seg.timestampLabel || formatSecondsToTimestamp(sec);
                  return (
                    <div
                      key={seg.id || idx}
                      onClick={() => handleJumpToSeconds(sec)}
                      style={{
                        padding: '0.55rem 0.7rem',
                        borderRadius: '8px',
                        backgroundColor: 'var(--surface-muted)',
                        border: '1px solid var(--border-color)',
                        cursor: 'pointer',
                        display: 'flex',
                        gap: '0.55rem',
                        alignItems: 'flex-start',
                      }}
                    >
                      <span style={{
                        fontSize: '0.72rem',
                        fontWeight: 700,
                        padding: '0.12rem 0.45rem',
                        borderRadius: '9999px',
                        backgroundColor: 'var(--primary-light)',
                        color: 'var(--primary)',
                        border: '1px solid var(--primary-border)',
                        flexShrink: 0,
                      }}>
                        ▶ {label}
                      </span>
                      <span style={{ fontSize: '0.8rem', color: 'var(--text-main)', lineHeight: 1.5 }}>
                        {seg.content || seg.text}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div style={{ flex: 1, minHeight: 0, backgroundColor: 'var(--bg-color)' }}>
          <iframe
            key={targetUrl}
            src={targetUrl}
            title={filename || '講義預覽'}
            style={{ width: '100%', height: '100%', border: 'none' }}
          />
        </div>
      )}
        </>
      )}
    </aside>
  );
}
