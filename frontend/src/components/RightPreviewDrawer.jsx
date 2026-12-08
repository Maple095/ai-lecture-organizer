import React from 'react';
import { getDocumentActionUrl } from '../utils/api';

export default function RightPreviewDrawer({ previewState, onClose, onReleaseBinary }) {
  if (!previewState) return null;

  const { documentId, filename, fileExtension, pageNumber, snippet, sourceLocation, hasBinary } = previewState;
  const pageNum = pageNumber ?? sourceLocation?.pageNumber ?? sourceLocation?.slideNumber ?? null;
  const isPptx = fileExtension === '.pptx' || sourceLocation?.type === 'pptx';
  const basePreviewUrl = getDocumentActionUrl(documentId, 'preview');
  const targetUrl = pageNum
    ? `${basePreviewUrl}${isPptx ? `#slide-${pageNum}` : `#page=${pageNum}`}`
    : basePreviewUrl;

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
            📖 {filename || '講義原文預覽'}
          </div>
          {pageNum && (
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
          )}
        </div>

        <div style={{ display: 'flex', gap: '0.35rem', flexShrink: 0, alignItems: 'center' }}>
          {hasBinary && onReleaseBinary && (
            <button
              type="button"
              onClick={() => onReleaseBinary(documentId, filename)}
              style={{
                padding: '0.28rem 0.5rem',
                fontSize: '0.72rem',
                backgroundColor: 'var(--warning-bg)',
                color: 'var(--warning)',
                border: '1px solid var(--warning)',
                borderRadius: '6px',
                fontWeight: 600,
              }}
              title="釋放原始檔空間，保留 AI 問答與搜尋能力"
            >
              🧹 釋放原始檔空間
            </button>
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
            title="在新分頁開啟完整預覽"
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

      {snippet && (
        <div style={{
          padding: '0.85rem 1rem',
          borderBottom: '1px solid var(--border-color)',
          backgroundColor: 'var(--primary-light)',
          maxHeight: '210px',
          overflowY: 'auto',
        }}>
          <div style={{ fontSize: '0.74rem', fontWeight: 700, color: 'var(--primary)', marginBottom: '0.3rem' }}>
            📌 引用來源原文段落
          </div>
          <div style={{
            fontSize: '0.82rem',
            lineHeight: 1.55,
            color: 'var(--text-main)',
            backgroundColor: 'var(--surface-color)',
            border: '1px solid var(--primary-border)',
            borderRadius: '8px',
            padding: '0.6rem 0.75rem',
            whiteSpace: 'pre-wrap',
          }}>
            {snippet}
          </div>
        </div>
      )}

      <div style={{ flex: 1, minHeight: 0, backgroundColor: 'var(--bg-color)' }}>
        <iframe
          key={targetUrl}
          src={targetUrl}
          title={filename || '講義預覽'}
          style={{ width: '100%', height: '100%', border: 'none' }}
        />
      </div>
    </aside>
  );
}
