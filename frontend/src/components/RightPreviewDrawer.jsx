import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import { apiFetch, getDocumentActionUrl, isVideoDocument } from '../utils/api';
import { findEvidence } from '../utils/citationEvidence';
import { readStoredAiSettings } from './AiSettingsModal';
import PageThumbnailPreview, { getCachedPdfDocument } from './PageThumbnailPreview';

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

function normalizeTokens(text) {
  if (!text || typeof text !== 'string') return [];
  const cleaned = text
    .replace(/\[(?:第\s*\d+\s*頁|投影片\s*\d+)\]/g, ' ')
    .replace(/\\[a-zA-Z]+/g, ' ')
    .replace(/[$\\{}()[\],.;:!?，。；：！？、「」『』"'`~^*]/g, ' ')
    .toLowerCase();
  const raw = cleaned.split(/\s+/).map((t) => t.trim()).filter(Boolean);
  const tokens = [];
  for (const t of raw) {
    if (/[\u4e00-\u9fa5]/.test(t) && t.length > 2) {
      // 中文詞彙保留整詞與雙字元切分，提升比對容錯率
      tokens.push(t);
      for (let i = 0; i < t.length - 1; i += 1) {
        tokens.push(t.slice(i, i + 2));
      }
    } else if (t.length >= 2) {
      tokens.push(t);
    }
  }
  return Array.from(new Set(tokens));
}

function computePdfHighlightBoxes(textContent, cssViewport, rawSource, fallbackQuery = '', options = {}) {
  const items = Array.isArray(textContent?.items) ? textContent.items : [];
  const hasTextLayer = items.some((it) => it && typeof it.str === 'string' && it.str.trim().length > 0);
  if (!hasTextLayer) {
    return { hasTextLayer: false, highlights: [] };
  }

  // 步驟 A：將碎片化的 textContent.items 轉換為畫布座標並重組為「視覺行 (Visual Lines)」
  const positioned = [];
  for (const item of items) {
    const str = String(item?.str || '');
    if (!item || !item.transform || !str.trim()) continue;
    const tx = pdfjsLib.Util.transform(cssViewport.transform, item.transform);
    const fontHeight = Math.max(10, Math.hypot(tx[2], tx[3]) || ((item.height || 12) * cssViewport.scale));
    const minX = Math.max(0, tx[4]);
    const minY = Math.max(0, tx[5] - fontHeight * 0.85);
    const width = Math.max(4, (item.width || 0) * cssViewport.scale);
    const height = fontHeight * 1.18;
    positioned.push({
      str,
      baselineY: tx[5],
      fontHeight,
      minX,
      minY,
      maxX: minX + width,
      maxY: minY + height,
    });
  }

  positioned.sort((a, b) => a.baselineY - b.baselineY || a.minX - b.minX);

  const lines = [];
  for (const it of positioned) {
    const tolerance = Math.max(6, it.fontHeight * 0.45);
    let targetLine = null;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (Math.abs(it.baselineY - lines[i].baselineY) <= tolerance) {
        targetLine = lines[i];
        break;
      }
      if (it.baselineY - lines[i].baselineY > tolerance * 2) break;
    }
    if (!targetLine) {
      lines.push({
        baselineY: it.baselineY,
        items: [it],
        minX: it.minX,
        minY: it.minY,
        maxX: it.maxX,
        maxY: it.maxY,
      });
    } else {
      targetLine.items.push(it);
      targetLine.minX = Math.min(targetLine.minX, it.minX);
      targetLine.minY = Math.min(targetLine.minY, it.minY);
      targetLine.maxX = Math.max(targetLine.maxX, it.maxX);
      targetLine.maxY = Math.max(targetLine.maxY, it.maxY);
    }
  }

  for (const line of lines) {
    line.items.sort((a, b) => a.minX - b.minX);
    let text = '';
    for (let i = 0; i < line.items.length; i += 1) {
      const curr = line.items[i];
      if (i > 0) {
        const prev = line.items[i - 1];
        const gap = curr.minX - prev.maxX;
        if (gap > 2 && !text.endsWith(' ') && !curr.str.startsWith(' ')) {
          text += ' ';
        }
      }
      text += curr.str;
    }
    line.lineText = text.trim();
    line.tokens = normalizeTokens(line.lineText);
    line.tokenSet = new Set(line.tokens);
  }

  // 嚴格模式（精確證據句）：一行文字的詞彙有 6 成以上出現在證據句裡才框起來
  if (options.strict) {
    const evidenceTokens = new Set(normalizeTokens(rawSource));
    const strictBoxes = [];
    lines.forEach((line) => {
      if (line.tokens.length === 0) return;
      const hits = line.tokens.filter((t) => evidenceTokens.has(t)).length;
      if (hits >= Math.min(2, line.tokens.length) && hits / line.tokens.length >= 0.6) {
        strictBoxes.push({
          left: line.minX,
          top: line.minY,
          width: Math.max(8, line.maxX - line.minX),
          height: Math.max(10, line.maxY - line.minY),
        });
      }
    });
    return { hasTextLayer: true, highlights: strictBoxes };
  }

  // 步驟 B：正規化 Token 滑動視窗比對（單行 + 相鄰 2~3 行段落視窗）
  const combinedSource = [rawSource, fallbackQuery].filter(Boolean).join(' ');
  const queryTokens = normalizeTokens(combinedSource);
  if (queryTokens.length === 0 || lines.length === 0) {
    return { hasTextLayer: true, highlights: [] };
  }

  const matchedLineIndices = new Set();

  // 先檢查單行與相鄰 2~3 行視窗的重疊率
  for (let start = 0; start < lines.length; start += 1) {
    for (let winSize = 1; winSize <= 3 && start + winSize <= lines.length; winSize += 1) {
      const winSet = new Set();
      for (let k = start; k < start + winSize; k += 1) {
        lines[k].tokens.forEach((t) => winSet.add(t));
      }
      if (winSet.size === 0) continue;

      let overlap = 0;
      for (const qt of queryTokens) {
        if (winSet.has(qt)) overlap += 1;
      }

      const denom = Math.min(queryTokens.length, winSet.size);
      const coverage = overlap / Math.max(1, denom);
      const minRequiredHits = queryTokens.length <= 2 ? 1 : 2;
      if (overlap >= minRequiredHits && coverage >= 0.35) {
        for (let k = start; k < start + winSize; k += 1) {
          // 僅標記實際有貢獻匹配 token 的行，避免無關空行或標題被誤框
          const lineHits = lines[k].tokens.filter((t) => queryTokens.includes(t)).length;
          if (lineHits > 0) matchedLineIndices.add(k);
        }
      }
    }
  }

  // 保底機制：若無任何視窗達 0.35（例如純中文筆記對照英文講義），提取英文專有名詞與關鍵詞取最高分 1~2 連續行
  if (matchedLineIndices.size === 0) {
    const englishTerms = (combinedSource.match(/[A-Za-z][A-Za-z0-9_-]{1,}/g) || [])
      .map((t) => t.toLowerCase());
    const fallbackTokens = Array.from(new Set([...englishTerms, ...queryTokens]));

    let bestScore = 0;
    let bestRange = [];
    for (let start = 0; start < lines.length; start += 1) {
      for (let winSize = 1; winSize <= 2 && start + winSize <= lines.length; winSize += 1) {
        const winTextLow = lines
          .slice(start, start + winSize)
          .map((l) => l.lineText.toLowerCase())
          .join(' ');
        let score = 0;
        for (const tok of fallbackTokens) {
          if (winTextLow.includes(tok)) {
            score += /^[a-z]/.test(tok) ? 2 : 1;
          }
        }
        if (score > bestScore) {
          bestScore = score;
          bestRange = [];
          for (let k = start; k < start + winSize; k += 1) {
            bestRange.push(k);
          }
        }
      }
    }
    if (bestScore > 0) {
      bestRange.forEach((idx) => matchedLineIndices.add(idx));
    }
  }

  // 步驟 C：繪製完整連續的整行螢光高亮框（上下左右 +3px 圓角內距）
  const highlights = Array.from(matchedLineIndices)
    .sort((a, b) => a - b)
    .map((idx) => {
      const line = lines[idx];
      return {
        left: Math.max(0, line.minX - 3),
        top: Math.max(0, line.minY - 3),
        width: Math.max(10, line.maxX - line.minX + 6),
        height: Math.max(12, line.maxY - line.minY + 6),
      };
    });

  return { hasTextLayer: true, highlights };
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

const STRONG_MARK_STYLE = {
  backgroundColor: 'rgba(249, 115, 22, 0.28)',
  color: 'inherit',
  borderBottom: '2px solid #ea580c',
  padding: '0 2px',
  borderRadius: '3px',
  fontWeight: 600,
};

/** 依證據句位置標亮：AI 實際引用的句子用橘色粗標，其餘文字保留原本的關鍵字淡標 */
function renderEvidenceText(text, quotes, queryText, firstRef) {
  if (!quotes || quotes.length === 0) return renderHighlightedSnippet(text, queryText);
  const parts = [];
  let cursor = 0;
  quotes.forEach((q, i) => {
    if (q.start > cursor) parts.push(<span key={`t${i}`}>{renderHighlightedSnippet(text.slice(cursor, q.start), queryText)}</span>);
    parts.push(
      <mark key={`q${i}`} ref={i === 0 ? firstRef : null} data-evidence="true" style={STRONG_MARK_STYLE}>
        {text.slice(q.start, q.end)}
      </mark>
    );
    cursor = q.end;
  });
  if (cursor < text.length) parts.push(<span key="tail">{renderHighlightedSnippet(text.slice(cursor), queryText)}</span>);
  return parts;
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
  const [heatmapFilter, setHeatmapFilter] = useState('all'); // 'all' | 'hits'
  const [expandedPageText, setExpandedPageText] = useState({});
  const [overridePageNum, setOverridePageNum] = useState(null);
  const [overrideSnippet, setOverrideSnippet] = useState(null);
  const [pdfZoom, setPdfZoom] = useState(1);
  const [pdfPageState, setPdfPageState] = useState({ status: 'idle', error: '', isScanned: false, width: 0, height: 0, highlights: [] });
  const [nonPdfText, setNonPdfText] = useState({ loading: false, text: '' });
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxZoom, setLightboxZoom] = useState(1.5);
  const [lightboxPdfState, setLightboxPdfState] = useState({ status: 'idle', error: '', isScanned: false, width: 0, height: 0, highlights: [] });
  const videoRef = useRef(null);
  const pdfCanvasRef = useRef(null);
  const pdfScrollRef = useRef(null);
  const firstHighlightRef = useRef(null);
  const lightboxCanvasRef = useRef(null);
  const lightboxScrollRef = useRef(null);
  const lightboxFirstHighlightRef = useRef(null);

  const documentId = previewState?.documentId || previewState?.document_id || null;
  const filename = previewState?.filename || previewState?.documentTitle || previewState?.document_title || previewState?.title || '';
  const fileExtension = previewState?.fileExtension || previewState?.file_extension || '';
  const pageNumber = previewState?.pageNumber ?? previewState?.page_number ?? null;
  const snippet = overrideSnippet ?? previewState?.sourceQuote ?? previewState?.snippet ?? previewState?.content ?? '';
  const sourceLocation = previewState?.sourceLocation;
  // AI 回答中引用這個來源的那句話（或心智圖節點），用來找出原文裡真正被引用的句子
  const claim = previewState?.answerSentence || '';
  const evidence = useMemo(
    () => (claim ? findEvidence(claim, previewState?.sourceQuote || snippet || '') : { quotes: [], score: 0 }),
    [claim, previewState?.sourceQuote, snippet]
  );
  const evidenceText = evidence.quotes.map((q) => q.text).join(' ');
  const evidenceMarkRef = useRef(null);
  const requestedStart = previewState?.startSeconds ?? sourceLocation?.startSeconds ?? 0;
  const seekToken = previewState?.seekToken ?? 0;
  const citedPages = useMemo(() => {
    const raw = Array.isArray(previewState?.citedPages) ? previewState.citedPages : [];
    const map = new Map();
    for (const entry of raw) {
      if (typeof entry === 'number' && Number.isFinite(entry) && entry > 0) {
        if (!map.has(entry)) map.set(entry, { pageNumber: entry, snippet: '' });
      } else if (entry && (entry.pageNumber || entry.page_number)) {
        const p = Number(entry.pageNumber || entry.page_number);
        if (Number.isFinite(p) && p > 0 && !map.has(p)) {
          map.set(p, {
            pageNumber: p,
            snippet: entry.sourceQuote || entry.snippet || entry.content || '',
          });
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => a.pageNumber - b.pageNumber);
  }, [previewState?.citedPages]);

  const ext = (fileExtension || '').toLowerCase();
  const mime = (previewState?.mimeType || '').toLowerCase();
  const isVideo = isVideoDocument({
    file_extension: fileExtension,
    mime_type: previewState?.mimeType,
  });
  const isPdf = !isVideo && (ext === '.pdf' || mime === 'application/pdf' || /\.pdf$/i.test(filename || ''));
  const isImage = !isVideo && !isPdf && (['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext) || mime.startsWith('image/'));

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
    setExpandedPageText({});
    if (drawerTab === 'heatmap' && documentId) {
      loadHeatmap();
    }
  }, [documentId, drawerTab, loadHeatmap]);

  useEffect(() => {
    setOverridePageNum(null);
    setOverrideSnippet(null);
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

  const pageNum = overridePageNum ?? pageNumber ?? sourceLocation?.pageNumber ?? sourceLocation?.slideNumber ?? null;
  const targetSinglePage = Math.max(1, Number(pageNum) || 1);
  const isPptx = fileExtension === '.pptx' || sourceLocation?.type === 'pptx';
  const basePreviewUrl = documentId ? getDocumentActionUrl(documentId, 'preview') : '';
  const targetUrl = basePreviewUrl && pageNum
    ? `${basePreviewUrl}${isPptx ? `#slide-${pageNum}` : `#page=${pageNum}`}`
    : basePreviewUrl;

  function handleJumpToHeatmapPage(targetPage) {
    setOverridePageNum(targetPage);
    setOverrideSnippet(null);
    setDrawerTab('preview');
  }

  // 單頁 PDF 渲染 ＋ 原位文字層螢光高亮
  useEffect(() => {
    if (!previewState || drawerTab !== 'preview' || !isPdf || !documentId || !basePreviewUrl) {
      return;
    }
    let cancelled = false;
    let renderTask = null;

    async function renderCitedPdfPage() {
      try {
        setPdfPageState((prev) => ({ ...prev, status: 'loading', error: '' }));
        const pdfDoc = await getCachedPdfDocument(basePreviewUrl);
        if (cancelled) return;

        const safePage = Math.min(Math.max(1, targetSinglePage), pdfDoc.numPages);
        const page = await pdfDoc.getPage(safePage);
        if (cancelled || !pdfCanvasRef.current) return;

        const containerWidth = Math.max(300, (pdfScrollRef.current?.clientWidth || 440) - 32);
        const unscaledViewport = page.getViewport({ scale: 1 });
        const cssScale = (containerWidth / unscaledViewport.width) * pdfZoom;
        const cssViewport = page.getViewport({ scale: cssScale });
        const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
        const renderViewport = page.getViewport({ scale: cssScale * dpr });

        const canvas = pdfCanvasRef.current;
        const ctx = canvas.getContext('2d');
        canvas.width = Math.floor(renderViewport.width);
        canvas.height = Math.floor(renderViewport.height);
        canvas.style.width = `${Math.floor(cssViewport.width)}px`;
        canvas.style.height = `${Math.floor(cssViewport.height)}px`;

        renderTask = page.render({ canvasContext: ctx, viewport: renderViewport });
        await renderTask.promise;
        if (cancelled) return;

        // 取得該頁文字層並比對引用段落座標
        const textContent = await page.getTextContent();
        if (cancelled) return;

        const rawSource = previewState?.sourceQuote || snippet || '';
        const { hasTextLayer, highlights } = computePdfHighlightBoxes(
          textContent,
          cssViewport,
          rawSource,
          previewState?.highlightQuery || ''
        );
        // 精確證據句：只框 AI 實際引用的那幾句（橘色），整段來源維持淡黃色
        const strongHighlights = evidenceText
          ? computePdfHighlightBoxes(textContent, cssViewport, evidenceText, '', { strict: true }).highlights
          : [];

        setPdfPageState({
          status: 'ready',
          error: '',
          isScanned: !hasTextLayer,
          width: Math.floor(cssViewport.width),
          height: Math.floor(cssViewport.height),
          highlights,
          strongHighlights,
        });
      } catch (err) {
        if (err?.name === 'RenderingCancelledException' || cancelled) return;
        setPdfPageState({
          status: 'error',
          error: err?.message || 'PDF 頁面載入失敗',
          isScanned: false,
          width: 0,
          height: 0,
          highlights: [],
        });
      }
    }

    renderCitedPdfPage();
    return () => {
      cancelled = true;
      if (renderTask) {
        try {
          renderTask.cancel();
        } catch {
          // ignore
        }
      }
    };
  }, [previewState, drawerTab, isPdf, documentId, basePreviewUrl, targetSinglePage, pdfZoom, snippet, evidenceText]);

  // 自動捲動對焦至第一個高亮框
  useEffect(() => {
    if (pdfPageState.status !== 'ready') return;
    const target = evidenceMarkRef.current || (pdfPageState.highlights.length > 0 ? firstHighlightRef.current : null);
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [pdfPageState.status, pdfPageState.highlights, pdfPageState.strongHighlights]);

  // 非 PDF 文字：捲動到橘色證據句
  useEffect(() => {
    if (!isPdf && evidenceMarkRef.current) {
      evidenceMarkRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [isPdf, evidence, nonPdfText.text]);

  // 燈箱全螢幕高 DPI PDF 渲染 ＋ 原位螢光高亮
  useEffect(() => {
    if (!lightboxOpen || !isPdf || !documentId || !basePreviewUrl) return;
    let cancelled = false;
    let renderTask = null;

    async function renderLightboxPdf() {
      try {
        setLightboxPdfState((prev) => ({ ...prev, status: 'loading', error: '' }));
        const pdfDoc = await getCachedPdfDocument(basePreviewUrl);
        if (cancelled) return;

        const safePage = Math.min(Math.max(1, targetSinglePage), pdfDoc.numPages);
        const page = await pdfDoc.getPage(safePage);
        if (cancelled || !lightboxCanvasRef.current) return;

        const baseWidth = Math.min(760, Math.max(460, (window.innerWidth || 1200) * 0.56));
        const unscaledViewport = page.getViewport({ scale: 1 });
        const cssScale = (baseWidth / unscaledViewport.width) * lightboxZoom;
        const cssViewport = page.getViewport({ scale: cssScale });
        const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
        const renderViewport = page.getViewport({ scale: cssScale * dpr });

        const canvas = lightboxCanvasRef.current;
        const ctx = canvas.getContext('2d');
        canvas.width = Math.floor(renderViewport.width);
        canvas.height = Math.floor(renderViewport.height);
        canvas.style.width = `${Math.floor(cssViewport.width)}px`;
        canvas.style.height = `${Math.floor(cssViewport.height)}px`;

        renderTask = page.render({ canvasContext: ctx, viewport: renderViewport });
        await renderTask.promise;
        if (cancelled) return;

        const textContent = await page.getTextContent();
        if (cancelled) return;

        const rawSource = previewState?.sourceQuote || snippet || '';
        const { hasTextLayer, highlights } = computePdfHighlightBoxes(
          textContent,
          cssViewport,
          rawSource,
          previewState?.highlightQuery || ''
        );

        setLightboxPdfState({
          status: 'ready',
          error: '',
          isScanned: !hasTextLayer,
          width: Math.floor(cssViewport.width),
          height: Math.floor(cssViewport.height),
          highlights,
          strongHighlights: evidenceText ? computePdfHighlightBoxes(textContent, cssViewport, evidenceText, '', { strict: true }).highlights : [],
        });
      } catch (err) {
        if (err?.name === 'RenderingCancelledException' || cancelled) return;
        setLightboxPdfState({
          status: 'error',
          error: err?.message || '燈箱 PDF 渲染失敗',
          isScanned: false,
          width: 0,
          height: 0,
          highlights: [],
        });
      }
    }

    renderLightboxPdf();
    return () => {
      cancelled = true;
      if (renderTask) {
        try {
          renderTask.cancel();
        } catch {
          // ignore
        }
      }
    };
  }, [lightboxOpen, isPdf, documentId, basePreviewUrl, targetSinglePage, lightboxZoom, snippet, previewState?.highlightQuery, evidenceText]);

  // 燈箱自動對焦第一個高亮框
  useEffect(() => {
    if (lightboxOpen && lightboxPdfState.status === 'ready' && lightboxPdfState.highlights.length > 0 && lightboxFirstHighlightRef.current) {
      lightboxFirstHighlightRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [lightboxOpen, lightboxPdfState.status, lightboxPdfState.highlights]);

  // 燈箱鍵盤快捷鍵（Esc 關閉、Ctrl +/-/0 縮放）與 Ctrl+滾輪縮放
  useEffect(() => {
    if (!lightboxOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setLightboxOpen(false);
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        if (e.key === '=' || e.key === '+' || e.code === 'NumpadAdd') {
          e.preventDefault();
          setLightboxZoom((z) => Math.min(2.5, Math.round((z + 0.25) * 100) / 100));
        } else if (e.key === '-' || e.code === 'NumpadSubtract') {
          e.preventDefault();
          setLightboxZoom((z) => Math.max(0.75, Math.round((z - 0.25) * 100) / 100));
        } else if (e.key === '0' || e.code === 'Numpad0') {
          e.preventDefault();
          setLightboxZoom(1);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [lightboxOpen]);

  useEffect(() => {
    if (!lightboxOpen || !lightboxScrollRef.current) return;
    const el = lightboxScrollRef.current;
    const handleWheel = (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        const delta = e.deltaY < 0 ? 0.15 : -0.15;
        setLightboxZoom((z) => Math.min(2.5, Math.max(0.75, Math.round((z + delta) * 100) / 100)));
      }
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [lightboxOpen]);

  // 非 PDF 文件（DOCX / TXT / MD / PPTX）僅載入該被引用單頁內容
  useEffect(() => {
    if (!previewState || drawerTab !== 'preview' || isPdf || isVideo || isImage || !documentId) {
      return;
    }
    if (snippet && snippet.trim().length > 0) {
      setNonPdfText({ loading: false, text: snippet });
      return;
    }
    let cancelled = false;
    async function loadSinglePageChunks() {
      try {
        setNonPdfText({ loading: true, text: '' });
        const res = await apiFetch(`/api/analytics/heatmap/document/${documentId}`);
        const json = await res.json();
        if (cancelled) return;
        const chunks = json?.data?.chunks || [];
        const pageChunks = chunks.filter((c) => Number(c.page_number || 1) === targetSinglePage);
        const text = (pageChunks.length > 0 ? pageChunks : chunks.slice(0, 2))
          .map((c) => c.content)
          .join('\n\n');
        setNonPdfText({ loading: false, text });
      } catch {
        if (!cancelled) setNonPdfText({ loading: false, text: '' });
      }
    }
    loadSinglePageChunks();
    return () => { cancelled = true; };
  }, [previewState, drawerTab, isPdf, isVideo, isImage, documentId, snippet, targetSinglePage]);

  function handleJumpToSeconds(sec) {
    const clean = Math.max(0, Math.floor(Number(sec) || 0));
    setStartSeconds(clean);
    if (videoRef.current) {
      videoRef.current.currentTime = clean;
      videoRef.current.play().catch(() => {});
    }
  }

  if (!previewState || !documentId) return null;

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
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap', marginTop: '0.25rem' }}>
              <span style={{
                display: 'inline-block',
                fontSize: '0.72rem',
                fontWeight: 700,
                padding: '0.1rem 0.5rem',
                borderRadius: '9999px',
                backgroundColor: 'var(--primary-light)',
                color: 'var(--primary)',
                border: '1px solid var(--primary-border)',
              }}>
                第 {pageNum} {isPptx ? '張投影片' : '頁'}
              </span>
              {citedPages.length > 1 && citedPages.map((cp) => {
                const active = Number(cp.pageNumber) === Number(targetSinglePage);
                return (
                  <button
                    key={cp.pageNumber}
                    type="button"
                    onClick={() => {
                      setOverridePageNum(cp.pageNumber);
                      setOverrideSnippet(cp.snippet || '');
                      setDrawerTab('preview');
                    }}
                    style={{
                      fontSize: '0.68rem',
                      fontWeight: active ? 700 : 500,
                      padding: '0.08rem 0.42rem',
                      borderRadius: '6px',
                      border: active ? '1px solid var(--primary)' : '1px solid var(--border-color)',
                      backgroundColor: active ? 'var(--primary)' : 'var(--surface-muted)',
                      color: active ? '#ffffff' : 'var(--text-muted)',
                      cursor: 'pointer',
                    }}
                    title={`切換至引用第 ${cp.pageNumber} 頁`}
                  >
                    p.{cp.pageNumber}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>

        <div style={{ display: 'flex', gap: '0.35rem', flexShrink: 0, alignItems: 'center' }}>
          {isPdf && drawerTab === 'preview' && (
            <div style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '2px',
              padding: '2px',
              borderRadius: '6px',
              border: '1px solid var(--border-color)',
              backgroundColor: 'var(--surface-muted)',
            }}>
              {[1, 1.25, 1.5].map((z) => (
                <button
                  key={z}
                  type="button"
                  onClick={() => setPdfZoom(z)}
                  style={{
                    fontSize: '0.68rem',
                    fontWeight: pdfZoom === z ? 700 : 500,
                    padding: '0.18rem 0.4rem',
                    borderRadius: '4px',
                    border: 'none',
                    backgroundColor: pdfZoom === z ? 'var(--primary)' : 'transparent',
                    color: pdfZoom === z ? '#ffffff' : 'var(--text-muted)',
                    cursor: 'pointer',
                  }}
                >
                  {Math.round(z * 100)}%
                </button>
              ))}
            </div>
          )}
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

      {/* 引用資訊卡：AI 的說法 ↔ 原文依據（橘色標亮處） */}
      {drawerTab === 'preview' && !isVideo && claim && (
        <div
          data-testid="citation-info-card"
          style={{
            margin: '0.6rem 1rem 0',
            padding: '0.6rem 0.75rem',
            borderRadius: '10px',
            border: '1px solid rgba(234, 88, 12, 0.35)',
            backgroundColor: 'rgba(255, 237, 213, 0.55)',
            fontSize: '0.78rem',
            lineHeight: 1.6,
            color: 'var(--text-main)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', fontWeight: 700, color: '#c2410c' }}>
            <span>
              📌 引用資訊{previewState?.citationIndex ? ` · 來源 ${previewState.citationIndex}` : ''}
              {pageNumber ? ` · ${fileExtension === '.pptx' || sourceLocation?.type === 'pptx' ? '投影片' : '第'} ${pageNumber}${fileExtension === '.pptx' || sourceLocation?.type === 'pptx' ? '' : ' 頁'}` : ''}
            </span>
            {evidence.quotes.length > 0 && <span title="AI 句子與原文句子的用詞重疊程度">吻合度 {Math.round(evidence.score * 100)}%</span>}
          </div>
          <div style={{ marginTop: '0.25rem' }}>
            <span style={{ color: 'var(--text-muted)' }}>AI 的說法：</span>「{claim}」
          </div>
          {evidence.quotes.length > 0 ? (
            <div style={{ marginTop: '0.15rem' }}>
              <span style={{ color: 'var(--text-muted)' }}>原文依據：</span>
              <mark style={STRONG_MARK_STYLE}>{evidence.quotes.map((q) => q.text).join(' ')}</mark>
            </div>
          ) : (
            <div style={{ marginTop: '0.15rem', color: 'var(--text-muted)' }}>找不到逐字對應的句子，下方以淡黃色標示整段來源。</div>
          )}
          {isPdf && pdfPageState.status === 'ready' && pdfPageState.isScanned && (
            <div style={{ marginTop: '0.15rem', color: 'var(--text-muted)' }}>這是掃描版 PDF（沒有文字層），只能跳到所在頁面，無法在圖上框出句子。</div>
          )}
        </div>
      )}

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
      ) : isVideo ? (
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
      ) : isPdf ? (
        <div
          ref={pdfScrollRef}
          style={{
            flex: 1,
            minHeight: 0,
            overflow: 'auto',
            backgroundColor: 'var(--bg-color)',
            padding: '1rem',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '0.75rem',
          }}
        >
          {pdfPageState.isScanned && (
            <div style={{
              width: '100%',
              padding: '0.45rem 0.75rem',
              borderRadius: '8px',
              backgroundColor: 'var(--warning-bg)',
              border: '1px solid var(--warning)',
              color: 'var(--warning)',
              fontSize: '0.75rem',
              fontWeight: 600,
              textAlign: 'center',
            }}>
              此為掃描影像頁，已為您定位至第 {targetSinglePage} 頁
            </div>
          )}

          {pdfPageState.status === 'loading' && (
            <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', padding: '1.5rem 0' }}>
              ⏳ 正在渲染第 {targetSinglePage} 頁與原位螢光標記...
            </div>
          )}

          {pdfPageState.status === 'error' && (
            <div style={{
              width: '100%',
              padding: '0.75rem',
              borderRadius: '8px',
              backgroundColor: 'var(--danger-bg)',
              border: '1px solid var(--danger)',
              color: 'var(--danger)',
              fontSize: '0.78rem',
            }}>
              {pdfPageState.error}
            </div>
          )}

          <div
            onClick={() => setLightboxOpen(true)}
            title="點擊全螢幕放大檢視"
            style={{
              position: 'relative',
              width: pdfPageState.width ? `${pdfPageState.width}px` : 'auto',
              height: pdfPageState.height ? `${pdfPageState.height}px` : 'auto',
              boxShadow: '0 8px 28px rgba(0,0,0,0.35)',
              borderRadius: '4px',
              overflow: 'hidden',
              backgroundColor: '#ffffff',
              flexShrink: 0,
              cursor: 'zoom-in',
            }}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setLightboxOpen(true);
              }}
              style={{
                position: 'absolute',
                top: '8px',
                right: '8px',
                zIndex: 5,
                padding: '0.28rem 0.6rem',
                borderRadius: '9999px',
                border: '1px solid rgba(255,255,255,0.35)',
                backgroundColor: 'rgba(15, 23, 42, 0.78)',
                color: '#f8fafc',
                fontSize: '0.72rem',
                fontWeight: 600,
                cursor: 'pointer',
                backdropFilter: 'blur(4px)',
              }}
              title="全螢幕放大檢視"
            >
              🔍 放大檢視
            </button>
            <canvas ref={pdfCanvasRef} style={{ display: 'block' }} />
            <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
              {pdfPageState.highlights.map((box, idx) => (
                <div
                  key={idx}
                  ref={idx === 0 ? firstHighlightRef : null}
                  style={{
                    position: 'absolute',
                    left: `${box.left}px`,
                    top: `${box.top}px`,
                    width: `${box.width}px`,
                    height: `${box.height}px`,
                    background: pdfPageState.strongHighlights?.length ? 'rgba(250, 204, 21, 0.18)' : 'rgba(250, 204, 21, 0.38)',
                    borderBottom: pdfPageState.strongHighlights?.length ? 'none' : '2px solid rgba(234, 179, 8, 0.8)',
                    borderRadius: '2px',
                  }}
                />
              ))}
              {(pdfPageState.strongHighlights || []).map((box, idx) => (
                <div
                  key={`s${idx}`}
                  ref={idx === 0 ? evidenceMarkRef : null}
                  data-evidence="true"
                  style={{
                    position: 'absolute',
                    left: `${box.left - 2}px`,
                    top: `${box.top - 1}px`,
                    width: `${box.width + 4}px`,
                    height: `${box.height + 2}px`,
                    background: 'rgba(249, 115, 22, 0.30)',
                    outline: '2px solid #ea580c',
                    borderRadius: '3px',
                  }}
                />
              ))}
            </div>
          </div>
        </div>
      ) : isImage ? (
        <div style={{
          flex: 1,
          minHeight: 0,
          overflow: 'auto',
          backgroundColor: 'var(--bg-color)',
          padding: '1rem',
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'flex-start',
        }}>
          <div style={{ position: 'relative', cursor: 'zoom-in' }} onClick={() => setLightboxOpen(true)}>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setLightboxOpen(true);
              }}
              style={{
                position: 'absolute',
                top: '8px',
                right: '8px',
                zIndex: 5,
                padding: '0.28rem 0.6rem',
                borderRadius: '9999px',
                border: '1px solid rgba(255,255,255,0.35)',
                backgroundColor: 'rgba(15, 23, 42, 0.78)',
                color: '#f8fafc',
                fontSize: '0.72rem',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              🔍 放大檢視
            </button>
            <img
              src={basePreviewUrl}
              alt={filename || '圖片預覽'}
              style={{ maxWidth: '100%', borderRadius: '8px', boxShadow: '0 8px 24px rgba(0,0,0,0.25)' }}
            />
          </div>
        </div>
      ) : (
        <div style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          backgroundColor: 'var(--bg-color)',
          padding: '1rem',
        }}>
          <div
            onClick={() => setLightboxOpen(true)}
            title="點擊全螢幕放大檢視"
            style={{
              position: 'relative',
              padding: '2.2rem 1rem 0.95rem 1rem',
              borderRadius: '10px',
              backgroundColor: 'var(--surface-color)',
              border: '1px solid var(--border-color)',
              fontSize: '0.84rem',
              lineHeight: 1.72,
              color: 'var(--text-main)',
              whiteSpace: 'pre-wrap',
              cursor: 'zoom-in',
            }}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setLightboxOpen(true);
              }}
              style={{
                position: 'absolute',
                top: '8px',
                right: '8px',
                padding: '0.22rem 0.55rem',
                borderRadius: '9999px',
                border: '1px solid var(--border-color)',
                backgroundColor: 'var(--surface-muted)',
                color: 'var(--text-main)',
                fontSize: '0.7rem',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              🔍 放大檢視
            </button>
            {nonPdfText.loading ? (
              <span style={{ color: 'var(--text-muted)' }}>⏳ 載入第 {targetSinglePage} 頁內容中...</span>
            ) : nonPdfText.text ? (
              (() => {
                const shown = formatSourceSnippet(nonPdfText.text);
                const shownEvidence = claim ? findEvidence(claim, shown).quotes : [];
                return renderEvidenceText(shown, shownEvidence, previewState?.highlightQuery || '', evidenceMarkRef);
              })()
            ) : (
              <span style={{ color: 'var(--text-muted)' }}>暫無第 {targetSinglePage} 頁可顯示內容</span>
            )}
          </div>
        </div>
      )}

      {/* 全螢幕放大檢視燈箱（Lightbox） */}
      {lightboxOpen && (
        <div
          onClick={() => setLightboxOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1000,
            backgroundColor: 'rgba(2, 6, 23, 0.92)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          {/* 燈箱頂部工具列 */}
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              height: '56px',
              flexShrink: 0,
              padding: '0 20px',
              borderBottom: '1px solid rgba(148, 163, 184, 0.2)',
              backgroundColor: 'rgba(15, 23, 42, 0.95)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px',
              color: '#f1f5f9',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
              <span style={{ fontSize: '0.9rem', fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                📖 {filename || '講義放大檢視'}
              </span>
              {pageNum && (
                <span style={{
                  padding: '2px 8px',
                  borderRadius: '9999px',
                  backgroundColor: 'rgba(99, 102, 241, 0.25)',
                  border: '1px solid rgba(129, 140, 248, 0.5)',
                  color: '#c7d2fe',
                  fontSize: '0.74rem',
                  fontWeight: 700,
                  flexShrink: 0,
                }}>
                  第 {targetSinglePage} {isPptx ? '張投影片' : '頁'}
                </span>
              )}
              {citedPages.length > 1 && citedPages.map((cp) => {
                const active = Number(cp.pageNumber) === Number(targetSinglePage);
                return (
                  <button
                    key={cp.pageNumber}
                    type="button"
                    onClick={() => {
                      setOverridePageNum(cp.pageNumber);
                      setOverrideSnippet(cp.snippet || '');
                    }}
                    style={{
                      fontSize: '0.72rem',
                      fontWeight: active ? 700 : 500,
                      padding: '2px 8px',
                      borderRadius: '6px',
                      border: active ? '1px solid #818cf8' : '1px solid rgba(148, 163, 184, 0.3)',
                      backgroundColor: active ? '#4f46e5' : 'rgba(30, 41, 59, 0.8)',
                      color: active ? '#ffffff' : '#cbd5e1',
                      cursor: 'pointer',
                    }}
                  >
                    p.{cp.pageNumber}
                  </button>
                );
              })}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexShrink: 0 }}>
              {isPdf && (
                <>
                  <span style={{ fontSize: '0.72rem', color: '#94a3b8' }}>
                    Ctrl + +/-/0 · Ctrl+滾輪 · Esc 關閉
                  </span>
                  <div style={{
                    display: 'inline-flex',
                    gap: '3px',
                    padding: '3px',
                    borderRadius: '8px',
                    backgroundColor: 'rgba(30, 41, 59, 0.9)',
                    border: '1px solid rgba(148, 163, 184, 0.25)',
                  }}>
                    {[1, 1.25, 1.5, 2].map((z) => (
                      <button
                        key={z}
                        type="button"
                        onClick={() => setLightboxZoom(z)}
                        style={{
                          padding: '4px 9px',
                          borderRadius: '6px',
                          border: 'none',
                          backgroundColor: Math.abs(lightboxZoom - z) < 0.05 ? '#4f46e5' : 'transparent',
                          color: Math.abs(lightboxZoom - z) < 0.05 ? '#ffffff' : '#cbd5e1',
                          fontSize: '0.75rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        {Math.round(z * 100)}%
                      </button>
                    ))}
                  </div>
                </>
              )}
              <button
                type="button"
                onClick={() => setLightboxOpen(false)}
                style={{
                  padding: '6px 12px',
                  borderRadius: '8px',
                  border: '1px solid rgba(148, 163, 184, 0.3)',
                  backgroundColor: 'rgba(30, 41, 59, 0.9)',
                  color: '#f8fafc',
                  fontSize: '0.78rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                ✕ 關閉
              </button>
            </div>
          </div>

          {/* 燈箱內容捲動區 */}
          <div
            ref={lightboxScrollRef}
            style={{
              flex: 1,
              overflow: 'auto',
              padding: '28px',
              display: 'flex',
              justifyContent: 'center',
              alignItems: 'flex-start',
            }}
          >
            {isPdf ? (
              <div
                onClick={(e) => e.stopPropagation()}
                style={{
                  position: 'relative',
                  width: lightboxPdfState.width ? `${lightboxPdfState.width}px` : 'auto',
                  height: lightboxPdfState.height ? `${lightboxPdfState.height}px` : 'auto',
                  backgroundColor: '#ffffff',
                  borderRadius: '6px',
                  boxShadow: '0 24px 64px rgba(0, 0, 0, 0.65)',
                  overflow: 'hidden',
                  flexShrink: 0,
                }}
              >
                {lightboxPdfState.status === 'loading' && (
                  <div style={{
                    position: 'absolute',
                    top: '12px',
                    left: '50%',
                    transform: 'translateX(-50%)',
                    zIndex: 6,
                    padding: '4px 12px',
                    borderRadius: '9999px',
                    backgroundColor: 'rgba(15, 23, 42, 0.85)',
                    color: '#f8fafc',
                    fontSize: '0.75rem',
                  }}>
                    ⏳ 高解析度渲染中...
                  </div>
                )}
                <canvas ref={lightboxCanvasRef} style={{ display: 'block' }} />
                <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
                  {lightboxPdfState.highlights.map((box, idx) => (
                    <div
                      key={idx}
                      ref={idx === 0 ? lightboxFirstHighlightRef : null}
                      style={{
                        position: 'absolute',
                        left: `${box.left}px`,
                        top: `${box.top}px`,
                        width: `${box.width}px`,
                        height: `${box.height}px`,
                        background: 'rgba(250, 204, 21, 0.38)',
                        borderBottom: '2px solid rgba(234, 179, 8, 0.8)',
                        borderRadius: '2px',
                      }}
                    />
                  ))}
                  {(lightboxPdfState.strongHighlights || []).map((box, idx) => (
                    <div
                      key={`ls${idx}`}
                      style={{
                        position: 'absolute',
                        left: `${box.left - 2}px`,
                        top: `${box.top - 1}px`,
                        width: `${box.width + 4}px`,
                        height: `${box.height + 2}px`,
                        background: 'rgba(249, 115, 22, 0.30)',
                        outline: '2px solid #ea580c',
                        borderRadius: '3px',
                      }}
                    />
                  ))}
                </div>
              </div>
            ) : isImage ? (
              <img
                onClick={(e) => e.stopPropagation()}
                src={basePreviewUrl}
                alt={filename || '圖片放大檢視'}
                style={{ maxWidth: '92vw', maxHeight: '86vh', borderRadius: '8px', boxShadow: '0 24px 64px rgba(0,0,0,0.65)' }}
              />
            ) : (
              <div
                onClick={(e) => e.stopPropagation()}
                style={{
                  maxWidth: '820px',
                  width: '100%',
                  padding: '28px 32px',
                  borderRadius: '12px',
                  backgroundColor: '#ffffff',
                  color: '#0f172a',
                  fontSize: '1rem',
                  lineHeight: 1.85,
                  whiteSpace: 'pre-wrap',
                  boxShadow: '0 24px 64px rgba(0,0,0,0.65)',
                }}
              >
                {nonPdfText.text
                  ? renderHighlightedSnippet(
                      formatSourceSnippet(nonPdfText.text),
                      previewState?.highlightQuery || snippet
                    )
                  : '暫無內容'}
              </div>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
