import React, { useState, useEffect, useRef, useCallback } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import MarkdownRenderer from './MarkdownRenderer';
import PageThumbnailPreview from './PageThumbnailPreview';
import { getDocumentActionUrl } from '../utils/api';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
const bgPdfCache = new Map();

function getCachedBgPdf(url) {
  if (!bgPdfCache.has(url)) {
    const task = pdfjsLib.getDocument({ url, withCredentials: true });
    const promise = task.promise.catch((err) => {
      bgPdfCache.delete(url);
      throw err;
    });
    bgPdfCache.set(url, promise);
  }
  return bgPdfCache.get(url);
}

export const PAGE_WIDTH = 794;
export const PAGE_HEIGHT = 1123;

function renderPaperBackground(template, isDark) {
  const lineColor = isDark ? 'rgba(148, 163, 184, 0.22)' : 'rgba(148, 163, 184, 0.35)';
  const accentColor = isDark ? 'rgba(248, 113, 113, 0.35)' : 'rgba(239, 68, 68, 0.32)';
  const dotColor = isDark ? 'rgba(148, 163, 184, 0.35)' : 'rgba(100, 116, 139, 0.38)';

  if (template === 'blank') return null;

  if (template === 'lined') {
    const lines = [];
    for (let y = 64; y < PAGE_HEIGHT; y += 32) {
      lines.push(<line key={y} x1={0} y1={y} x2={PAGE_WIDTH} y2={y} stroke={lineColor} strokeWidth={1} />);
    }
    return (
      <svg width={PAGE_WIDTH} height={PAGE_HEIGHT} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
        <line x1={68} y1={0} x2={68} y2={PAGE_HEIGHT} stroke={accentColor} strokeWidth={1.2} />
        {lines}
      </svg>
    );
  }

  if (template === 'grid') {
    const elems = [];
    for (let x = 28; x < PAGE_WIDTH; x += 28) {
      elems.push(<line key={`vx-${x}`} x1={x} y1={0} x2={x} y2={PAGE_HEIGHT} stroke={lineColor} strokeWidth={0.8} />);
    }
    for (let y = 28; y < PAGE_HEIGHT; y += 28) {
      elems.push(<line key={`hy-${y}`} x1={0} y1={y} x2={PAGE_WIDTH} y2={y} stroke={lineColor} strokeWidth={0.8} />);
    }
    return (
      <svg width={PAGE_WIDTH} height={PAGE_HEIGHT} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
        {elems}
      </svg>
    );
  }

  if (template === 'dotted') {
    return (
      <svg width={PAGE_WIDTH} height={PAGE_HEIGHT} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
        <defs>
          <pattern id="gn-dot-pattern" width="24" height="24" patternUnits="userSpaceOnUse">
            <circle cx="12" cy="12" r="1.35" fill={dotColor} />
          </pattern>
        </defs>
        <rect width={PAGE_WIDTH} height={PAGE_HEIGHT} fill="url(#gn-dot-pattern)" />
      </svg>
    );
  }

  if (template === 'cornell') {
    const lines = [];
    for (let y = 122; y < PAGE_HEIGHT - 160; y += 32) {
      lines.push(<line key={y} x1={220} y1={y} x2={PAGE_WIDTH} y2={y} stroke={lineColor} strokeWidth={0.9} />);
    }
    return (
      <svg width={PAGE_WIDTH} height={PAGE_HEIGHT} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
        {/* 頂部主題區分隔線 */}
        <line x1={0} y1={90} x2={PAGE_WIDTH} y2={90} stroke={accentColor} strokeWidth={1.5} />
        {/* 左側線索欄分隔線 */}
        <line x1={220} y1={90} x2={220} y2={PAGE_HEIGHT - 160} stroke={accentColor} strokeWidth={1.5} />
        {/* 底部摘要區分隔線 */}
        <line x1={0} y1={PAGE_HEIGHT - 160} x2={PAGE_WIDTH} y2={PAGE_HEIGHT - 160} stroke={accentColor} strokeWidth={1.5} />
        {lines}
        <text x={24} y={55} fontSize="13" fontWeight="700" fill={isDark ? '#94a3b8' : '#64748b'}>
          主題 / 日期：
        </text>
        <text x={24} y={115} fontSize="11.5" fontWeight="700" fill={isDark ? '#94a3b8' : '#64748b'}>
          關鍵問題 / 線索 (Cues)
        </text>
        <text x={24} y={PAGE_HEIGHT - 135} fontSize="11.5" fontWeight="700" fill={isDark ? '#94a3b8' : '#64748b'}>
          總結摘要 (Summary)
        </text>
      </svg>
    );
  }

  return null;
}

function drawStrokeOnCanvas(ctx, stroke, isDark) {
  const pts = stroke?.points || [];
  if (pts.length === 0) return;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = stroke.color || '#1e293b';

  if (stroke.tool === 'highlighter') {
    ctx.globalAlpha = 0.35;
    ctx.globalCompositeOperation = isDark ? 'screen' : 'multiply';
    ctx.lineWidth = (stroke.width || 3) * 4.5;
  } else {
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.lineWidth = stroke.width || 2.5;
  }

  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  if (pts.length === 1) {
    ctx.lineTo(pts[0].x + 0.1, pts[0].y + 0.1);
  } else {
    for (let i = 1; i < pts.length - 1; i++) {
      const midX = (pts[i].x + pts[i + 1].x) / 2;
      const midY = (pts[i].y + pts[i + 1].y) / 2;
      ctx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last.x, last.y);
  }
  ctx.stroke();
  ctx.restore();
}

function isPointNearStroke(pt, stroke, threshold = 14) {
  const pts = stroke?.points || [];
  const r2 = threshold * threshold;
  for (let i = 0; i < pts.length; i++) {
    const dx = pt.x - pts[i].x;
    const dy = pt.y - pts[i].y;
    if (dx * dx + dy * dy <= r2) return true;
  }
  return false;
}

export default function GoodNotesCanvas({
  strokes = [],
  textBlocks = [],
  paperTemplate = 'lined',
  paperDarkMode = false,
  backgroundDocId = null,
  backgroundPageNumber = null,
  backgroundImageUrl = null,
  backgroundDocExtension = '',
  backgroundDocMimeType = '',
  activeTool = 'pen', // 'select' | 'pen' | 'highlighter' | 'eraser' | 'textbox'
  strokeColor = '#1e293b',
  strokeWidth = 2.5,
  zoom = 1,
  onStrokesChange,
  onTextBlocksChange,
  onRequestSelectTool,
}) {
  const canvasRef = useRef(null);
  const bgCanvasRef = useRef(null);
  const currentStrokeRef = useRef(null);
  const isDrawingRef = useRef(false);
  const [editingBlockId, setEditingBlockId] = useState(null);
  const blockDragRef = useRef(null);

  const bgExt = (backgroundDocExtension || '').toLowerCase();
  const bgMime = (backgroundDocMimeType || '').toLowerCase();
  const isBgPdf = Boolean(backgroundDocId) && (
    bgExt === '.pdf' || bgMime === 'application/pdf' || (!bgExt && !backgroundImageUrl)
  );
  const isBgImage = Boolean(backgroundImageUrl) || (
    Boolean(backgroundDocId) && (['.png', '.jpg', '.jpeg', '.webp'].includes(bgExt) || bgMime.startsWith('image/'))
  );

  // 渲染背景講義 PDF 頁面至底層 Canvas
  useEffect(() => {
    if (!isBgPdf || !backgroundDocId || !bgCanvasRef.current) return;
    let cancelled = false;
    let renderTask = null;

    async function renderBgPdf() {
      try {
        const url = getDocumentActionUrl(backgroundDocId, 'preview');
        const pdfDoc = await getCachedBgPdf(url);
        if (cancelled || !bgCanvasRef.current) return;

        const safePage = Math.min(Math.max(1, Number(backgroundPageNumber) || 1), pdfDoc.numPages);
        const page = await pdfDoc.getPage(safePage);
        if (cancelled || !bgCanvasRef.current) return;

        const unscaled = page.getViewport({ scale: 1 });
        const scale = Math.min(PAGE_WIDTH / unscaled.width, PAGE_HEIGHT / unscaled.height);
        const viewport = page.getViewport({ scale });

        const canvas = bgCanvasRef.current;
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);

        const offsetX = Math.max(0, (PAGE_WIDTH - viewport.width) / 2);
        const offsetY = Math.max(0, (PAGE_HEIGHT - viewport.height) / 2);
        ctx.save();
        ctx.translate(offsetX, offsetY);
        renderTask = page.render({ canvasContext: ctx, viewport });
        await renderTask.promise;
        ctx.restore();
      } catch {
        // ignore background render error
      }
    }

    renderBgPdf();
    return () => {
      cancelled = true;
      if (renderTask && typeof renderTask.cancel === 'function') {
        try {
          renderTask.cancel();
        } catch {
          // ignore
        }
      }
    };
  }, [isBgPdf, backgroundDocId, backgroundPageNumber]);

  const redrawCanvas = useCallback((strokeList) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
    for (const s of strokeList) {
      drawStrokeOnCanvas(ctx, s, paperDarkMode);
    }
  }, [paperDarkMode]);

  useEffect(() => {
    redrawCanvas(strokes);
  }, [strokes, redrawCanvas]);

  function getCanvasCoords(e) {
    const canvas = canvasRef.current;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * PAGE_WIDTH,
      y: ((e.clientY - rect.top) / rect.height) * PAGE_HEIGHT,
    };
  }

  function handleCanvasPointerDown(e) {
    if (activeTool === 'select' || activeTool === 'textbox') return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const pt = getCanvasCoords(e);
    isDrawingRef.current = true;

    if (activeTool === 'eraser') {
      const remaining = strokes.filter((s) => !isPointNearStroke(pt, s, 16));
      if (remaining.length !== strokes.length && onStrokesChange) {
        onStrokesChange(remaining);
      }
      return;
    }

    currentStrokeRef.current = {
      id: `st_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      tool: activeTool,
      color: strokeColor,
      width: strokeWidth,
      points: [pt],
    };
    const ctx = canvasRef.current?.getContext('2d');
    if (ctx) {
      drawStrokeOnCanvas(ctx, currentStrokeRef.current, paperDarkMode);
    }
  }

  function handleCanvasPointerMove(e) {
    if (!isDrawingRef.current) return;
    const pt = getCanvasCoords(e);

    if (activeTool === 'eraser') {
      const remaining = strokes.filter((s) => !isPointNearStroke(pt, s, 16));
      if (remaining.length !== strokes.length && onStrokesChange) {
        onStrokesChange(remaining);
      }
      return;
    }

    if (!currentStrokeRef.current) return;
    currentStrokeRef.current.points.push(pt);
    redrawCanvas([...strokes, currentStrokeRef.current]);
  }

  function handleCanvasPointerUp() {
    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;

    if (activeTool !== 'eraser' && currentStrokeRef.current) {
      const finished = currentStrokeRef.current;
      currentStrokeRef.current = null;
      if (onStrokesChange) {
        onStrokesChange([...strokes, finished]);
      }
    }
  }

  function handlePaperClick(e) {
    if (activeTool !== 'textbox') return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(24, Math.min(PAGE_WIDTH - 280, ((e.clientX - rect.left) / rect.width) * PAGE_WIDTH));
    const y = Math.max(24, Math.min(PAGE_HEIGHT - 120, ((e.clientY - rect.top) / rect.height) * PAGE_HEIGHT));

    const newBlock = {
      id: `tb_${Date.now()}`,
      x: Math.round(x),
      y: Math.round(y),
      width: 340,
      content: '在此輸入筆記內容（支援 Markdown 與 $LaTeX$ 公式）',
    };
    if (onTextBlocksChange) {
      onTextBlocksChange([...textBlocks, newBlock]);
    }
    setEditingBlockId(newBlock.id);
    if (onRequestSelectTool) onRequestSelectTool('select');
  }

  function handleBlockPointerDown(e, block) {
    if (activeTool !== 'select' || editingBlockId === block.id) return;
    e.stopPropagation();
    blockDragRef.current = {
      id: block.id,
      startX: e.clientX,
      startY: e.clientY,
      origX: block.x,
      origY: block.y,
    };
  }

  function handlePaperPointerMove(e) {
    const drag = blockDragRef.current;
    if (!drag) return;
    const dx = (e.clientX - drag.startX) / zoom;
    const dy = (e.clientY - drag.startY) / zoom;
    const nextX = Math.max(8, Math.min(PAGE_WIDTH - 120, Math.round(drag.origX + dx)));
    const nextY = Math.max(8, Math.min(PAGE_HEIGHT - 60, Math.round(drag.origY + dy)));
    if (onTextBlocksChange) {
      onTextBlocksChange(
        textBlocks.map((b) => (b.id === drag.id ? { ...b, x: nextX, y: nextY } : b))
      );
    }
  }

  function handlePaperPointerUp() {
    blockDragRef.current = null;
  }

  const isCanvasActive = activeTool === 'pen' || activeTool === 'highlighter' || activeTool === 'eraser';

  return (
    <div
      style={{
        width: `${PAGE_WIDTH * zoom}px`,
        height: `${PAGE_HEIGHT * zoom}px`,
        margin: '0 auto',
        position: 'relative',
        boxShadow: '0 8px 30px rgba(15, 23, 42, 0.16)',
        borderRadius: '6px',
        overflow: 'hidden',
        flexShrink: 0,
      }}
      onPointerMove={handlePaperPointerMove}
      onPointerUp={handlePaperPointerUp}
    >
      <div
        onClick={handlePaperClick}
        style={{
          width: `${PAGE_WIDTH}px`,
          height: `${PAGE_HEIGHT}px`,
          transform: `scale(${zoom})`,
          transformOrigin: 'top left',
          position: 'relative',
          backgroundColor: paperDarkMode ? '#1e293b' : '#fffef9',
          color: paperDarkMode ? '#f1f5f9' : '#0f172a',
          cursor: activeTool === 'textbox' ? 'text' : 'default',
        }}
      >
        {/* 底層 0：講義／PDF 背景頁與紙張底紋模板 */}
        {isBgPdf && (
          <canvas
            ref={bgCanvasRef}
            width={PAGE_WIDTH}
            height={PAGE_HEIGHT}
            style={{ position: 'absolute', inset: 0, zIndex: 0, pointerEvents: 'none' }}
          />
        )}
        {!isBgPdf && isBgImage && backgroundDocId && (
          <img
            src={getDocumentActionUrl(backgroundDocId, 'preview')}
            alt="講義背景頁"
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              objectFit: 'contain',
              zIndex: 0,
              pointerEvents: 'none',
            }}
          />
        )}
        {renderPaperBackground(paperTemplate, paperDarkMode)}

        {/* 下層 1：可自由拖曳與編輯的 Markdown / LaTeX 文字方塊層 */}
        <div style={{ position: 'absolute', inset: 0, zIndex: 2 }}>
          {textBlocks.map((block) => {
            const isEditing = editingBlockId === block.id;
            return (
              <div
                key={block.id}
                onPointerDown={(e) => handleBlockPointerDown(e, block)}
                style={{
                  position: 'absolute',
                  left: `${block.x}px`,
                  top: `${block.y}px`,
                  width: `${block.width || 340}px`,
                  maxWidth: `${PAGE_WIDTH - block.x - 16}px`,
                  backgroundColor: paperDarkMode ? 'rgba(15, 23, 42, 0.85)' : 'rgba(255, 255, 255, 0.88)',
                  border: activeTool === 'select'
                    ? '1.5px dashed var(--primary)'
                    : '1px solid rgba(148, 163, 184, 0.35)',
                  borderRadius: '8px',
                  padding: '0.45rem 0.6rem',
                  cursor: activeTool === 'select' && !isEditing ? 'move' : 'default',
                  pointerEvents: isCanvasActive ? 'none' : 'auto',
                }}
              >
                {activeTool === 'select' && (
                  <div style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.35rem',
                    marginBottom: '0.3rem',
                    borderBottom: '1px solid var(--border-color)',
                    paddingBottom: '0.2rem',
                  }}>
                    <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                      ⠿ 拖曳移動
                    </span>
                    <div style={{ display: 'inline-flex', gap: '0.25rem' }}>
                      <button
                        type="button"
                        onClick={() => setEditingBlockId(isEditing ? null : block.id)}
                        style={{
                          fontSize: '0.68rem',
                          padding: '0.1rem 0.4rem',
                          borderRadius: '4px',
                          border: '1px solid var(--border-color)',
                          backgroundColor: 'var(--surface-muted)',
                          color: 'var(--primary)',
                          cursor: 'pointer',
                        }}
                      >
                        {isEditing ? '✓ 完成' : '✏️ 編輯'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (onTextBlocksChange) {
                            onTextBlocksChange(textBlocks.filter((b) => b.id !== block.id));
                          }
                        }}
                        style={{
                          fontSize: '0.68rem',
                          padding: '0.1rem 0.35rem',
                          borderRadius: '4px',
                          border: 'none',
                          backgroundColor: 'var(--danger-bg)',
                          color: 'var(--danger)',
                          cursor: 'pointer',
                        }}
                        title="刪除文字方塊"
                      >
                        🗑️
                      </button>
                    </div>
                  </div>
                )}

                {isEditing ? (
                  <textarea
                    value={block.content}
                    autoFocus
                    rows={4}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (onTextBlocksChange) {
                        onTextBlocksChange(
                          textBlocks.map((b) => (b.id === block.id ? { ...b, content: val } : b))
                        );
                      }
                    }}
                    style={{
                      width: '100%',
                      fontSize: '0.82rem',
                      lineHeight: 1.5,
                      padding: '0.35rem',
                      borderRadius: '6px',
                      border: '1px solid var(--primary-border)',
                      backgroundColor: paperDarkMode ? '#0f172a' : '#ffffff',
                      color: paperDarkMode ? '#f1f5f9' : '#0f172a',
                      resize: 'vertical',
                    }}
                  />
                ) : block.type === 'doc_card' ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                    <div style={{ fontSize: '0.74rem', fontWeight: 700, color: 'var(--primary)' }}>
                      📄 {block.filename || '講義卡片'}{block.pageNumber ? ` · 第 ${block.pageNumber} 頁` : ''}
                    </div>
                    {block.documentId && (
                      <PageThumbnailPreview
                        documentId={block.documentId}
                        fileExtension={block.fileExtension}
                        mimeType={block.mimeType}
                        pageNumber={block.pageNumber || 1}
                        previewText={block.content}
                      />
                    )}
                  </div>
                ) : (
                  <div style={{ fontSize: '0.84rem', lineHeight: 1.6 }} onDoubleClick={() => setEditingBlockId(block.id)}>
                    <MarkdownRenderer content={block.content} />
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* 上層 2：HTML5 Canvas 向量手寫層 */}
        <canvas
          ref={canvasRef}
          width={PAGE_WIDTH}
          height={PAGE_HEIGHT}
          onPointerDown={handleCanvasPointerDown}
          onPointerMove={handleCanvasPointerMove}
          onPointerUp={handleCanvasPointerUp}
          onPointerCancel={handleCanvasPointerUp}
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 5,
            touchAction: 'none',
            pointerEvents: isCanvasActive ? 'auto' : 'none',
            cursor: activeTool === 'eraser' ? 'cell' : (isCanvasActive ? 'crosshair' : 'default'),
          }}
        />
      </div>
    </div>
  );
}
