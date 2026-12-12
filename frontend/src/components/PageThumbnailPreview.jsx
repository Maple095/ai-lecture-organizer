import React, { useState, useEffect, useRef } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { getDocumentActionUrl } from '../utils/api';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

// 快取已載入的 PDF 文件實例 Promise，避免同一份講義多個頁面重複下載
const pdfDocumentCache = new Map();

export function getCachedPdfDocument(url) {
  if (!pdfDocumentCache.has(url)) {
    const loadingTask = pdfjsLib.getDocument({
      url,
      withCredentials: true,
    });
    const promise = loadingTask.promise.catch((err) => {
      pdfDocumentCache.delete(url);
      throw err;
    });
    pdfDocumentCache.set(url, promise);
  }
  return pdfDocumentCache.get(url);
}

export default function PageThumbnailPreview({
  documentId,
  fileExtension = '',
  mimeType = '',
  pageNumber = 1,
  previewText = '',
  onClick,
}) {
  const ext = (fileExtension || '').toLowerCase();
  const mime = (mimeType || '').toLowerCase();
  const isPdf = ext === '.pdf' || mime === 'application/pdf';
  const isImage = ['.png', '.jpg', '.jpeg', '.webp'].includes(ext) || mime.startsWith('image/');

  const previewUrl = documentId ? getDocumentActionUrl(documentId, 'preview') : '';
  const containerRef = useRef(null);
  const canvasRef = useRef(null);
  const [inView, setInView] = useState(false);
  const [status, setStatus] = useState('idle'); // 'idle' | 'loading' | 'ready' | 'error'

  useEffect(() => {
    if (!isPdf || !containerRef.current) return;
    if (typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: '240px' }
    );
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [isPdf, documentId, pageNumber]);

  useEffect(() => {
    if (!isPdf || !inView || !previewUrl) return;

    let cancelled = false;
    let renderTask = null;

    async function renderPdfPage() {
      try {
        setStatus('loading');
        const pdfDoc = await getCachedPdfDocument(previewUrl);
        if (cancelled) return;

        const safePageNum = Math.min(Math.max(1, Number(pageNumber) || 1), pdfDoc.numPages);
        const page = await pdfDoc.getPage(safePageNum);
        if (cancelled || !canvasRef.current) return;

        const containerWidth = Math.max(220, containerRef.current?.clientWidth || 300);
        const unscaledViewport = page.getViewport({ scale: 1 });
        const cssScale = containerWidth / unscaledViewport.width;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const renderViewport = page.getViewport({ scale: cssScale * dpr });

        const canvas = canvasRef.current;
        const ctx = canvas.getContext('2d');
        canvas.width = Math.floor(renderViewport.width);
        canvas.height = Math.floor(renderViewport.height);
        canvas.style.width = `${Math.floor(unscaledViewport.width * cssScale)}px`;
        canvas.style.height = `${Math.floor(unscaledViewport.height * cssScale)}px`;

        renderTask = page.render({
          canvasContext: ctx,
          viewport: renderViewport,
        });
        await renderTask.promise;
        if (!cancelled) {
          setStatus('ready');
        }
      } catch (err) {
        if (!cancelled && err?.name !== 'RenderingCancelledException') {
          setStatus('error');
        }
      }
    }

    renderPdfPage();

    return () => {
      cancelled = true;
      if (renderTask && typeof renderTask.cancel === 'function') {
        try {
          renderTask.cancel();
        } catch {
          // ignore cancel errors
        }
      }
    };
  }, [isPdf, inView, previewUrl, pageNumber]);

  if (isPdf) {
    return (
      <div
        ref={containerRef}
        onClick={onClick}
        title={`點擊跳轉至第 ${pageNumber} 頁完整預覽`}
        style={{
          position: 'relative',
          width: '100%',
          minHeight: status === 'ready' ? 'auto' : '150px',
          borderRadius: '8px',
          overflow: 'hidden',
          backgroundColor: '#ffffff',
          border: '1px solid var(--border-color)',
          cursor: onClick ? 'pointer' : 'default',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {status !== 'ready' && status !== 'error' && (
          <div style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: 'var(--surface-muted)',
            color: 'var(--text-muted)',
            fontSize: '0.76rem',
          }}>
            ⏳ 載入第 {pageNumber} 頁預覽圖中...
          </div>
        )}
        {status === 'error' ? (
          <div style={{
            padding: '1rem',
            textAlign: 'center',
            color: 'var(--text-muted)',
            fontSize: '0.76rem',
            backgroundColor: 'var(--surface-muted)',
            width: '100%',
          }}>
            📄 第 {pageNumber} 頁（點擊開啟原文預覽）
          </div>
        ) : (
          <canvas
            ref={canvasRef}
            style={{
              display: status === 'ready' ? 'block' : 'none',
              width: '100%',
              height: 'auto',
            }}
          />
        )}
      </div>
    );
  }

  if (isImage && previewUrl) {
    return (
      <div
        onClick={onClick}
        title="點擊檢視原圖"
        style={{
          width: '100%',
          borderRadius: '8px',
          overflow: 'hidden',
          border: '1px solid var(--border-color)',
          backgroundColor: 'var(--surface-color)',
          cursor: onClick ? 'pointer' : 'default',
        }}
      >
        <img
          src={previewUrl}
          alt={`第 ${pageNumber} 頁圖片預覽`}
          style={{ width: '100%', maxHeight: '220px', objectFit: 'contain', display: 'block' }}
        />
      </div>
    );
  }

  // PPTX / DOCX / 純文字檔案的視覺摘要卡片
  const excerpt = (previewText || '').trim();
  const shortExcerpt = excerpt.length > 140 ? `${excerpt.slice(0, 140)}...` : excerpt;
  return (
    <div
      onClick={onClick}
      title={`點擊檢視第 ${pageNumber} 頁完整內容`}
      style={{
        width: '100%',
        borderRadius: '8px',
        border: '1px solid var(--border-color)',
        backgroundColor: 'var(--surface-color)',
        padding: '0.75rem 0.85rem',
        cursor: onClick ? 'pointer' : 'default',
      }}
    >
      <div style={{
        fontSize: '0.72rem',
        fontWeight: 700,
        color: 'var(--primary)',
        marginBottom: '0.35rem',
        display: 'flex',
        alignItems: 'center',
        gap: '0.3rem',
      }}>
        <span>📑</span>
        <span>{ext === '.pptx' ? `投影片 #${pageNumber}` : `第 ${pageNumber} 頁文件摘要`}</span>
      </div>
      <div style={{
        fontSize: '0.78rem',
        lineHeight: 1.55,
        color: 'var(--text-main)',
      }}>
        {shortExcerpt || '（此頁無文字摘錄，點擊檢視原文）'}
      </div>
    </div>
  );
}
