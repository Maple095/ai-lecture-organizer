import React, { useState, useEffect, useRef } from 'react';
import { apiFetch, getDocumentActionUrl } from '../utils/api';
import { extractYoutubeVideoId, isVideoDocument } from './VideoImportModal';

export function formatSecondsToTimestamp(sec) {
  const total = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export default function RightPreviewDrawer({ previewState, onClose }) {
  const [startSeconds, setStartSeconds] = useState(0);
  const [transcriptSegments, setTranscriptSegments] = useState([]);
  const [loadingTranscript, setLoadingTranscript] = useState(false);
  const videoRef = useRef(null);

  const documentId = previewState?.documentId;
  const filename = previewState?.filename;
  const fileExtension = previewState?.fileExtension;
  const pageNumber = previewState?.pageNumber;
  const snippet = previewState?.snippet;
  const sourceLocation = previewState?.sourceLocation;
  const requestedStart = previewState?.startSeconds ?? sourceLocation?.startSeconds ?? 0;
  const seekToken = previewState?.seekToken ?? 0;

  const youtubeId =
    previewState?.youtubeVideoId ||
    previewState?.videoId ||
    sourceLocation?.videoId ||
    extractYoutubeVideoId(previewState?.externalUrl || previewState?.sourceUrl || '');

  const isVideo = Boolean(youtubeId) || isVideoDocument({
    file_extension: fileExtension,
    mime_type: previewState?.mimeType,
    source_type: previewState?.sourceType,
    youtube_video_id: youtubeId,
  });

  useEffect(() => {
    setStartSeconds(Math.max(0, Math.floor(Number(requestedStart) || 0)));
  }, [documentId, requestedStart, seekToken]);

  // 本機影片精準跳轉秒數
  useEffect(() => {
    if (!isVideo || youtubeId || !videoRef.current) return;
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
  }, [isVideo, youtubeId, startSeconds, seekToken]);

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

  const pageNum = pageNumber ?? sourceLocation?.pageNumber ?? sourceLocation?.slideNumber ?? null;
  const isPptx = fileExtension === '.pptx' || sourceLocation?.type === 'pptx';
  const basePreviewUrl = getDocumentActionUrl(documentId, 'preview');
  const targetUrl = pageNum
    ? `${basePreviewUrl}${isPptx ? `#slide-${pageNum}` : `#page=${pageNum}`}`
    : basePreviewUrl;

  const youtubeEmbedUrl = youtubeId
    ? `https://www.youtube.com/embed/${youtubeId}?autoplay=${seekToken > 0 ? 1 : 0}&start=${startSeconds}`
    : '';

  function handleJumpToSeconds(sec) {
    const clean = Math.max(0, Math.floor(Number(sec) || 0));
    setStartSeconds(clean);
    if (!youtubeId && videoRef.current) {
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
            href={youtubeId ? `https://www.youtube.com/watch?v=${youtubeId}&t=${startSeconds}s` : targetUrl}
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

      {snippet && (
        <div style={{
          padding: '0.75rem 1rem',
          borderBottom: '1px solid var(--border-color)',
          backgroundColor: 'var(--primary-light)',
          maxHeight: '160px',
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
            padding: '0.55rem 0.7rem',
            whiteSpace: 'pre-wrap',
          }}>
            {snippet}
          </div>
        </div>
      )}

      {isVideo ? (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' }}>
          {/* 頂部影片播放器 */}
          <div style={{ padding: '0.75rem 1rem', borderBottom: '1px solid var(--border-color)', backgroundColor: 'var(--surface-muted)' }}>
            {youtubeId ? (
              <div style={{ position: 'relative', width: '100%', paddingBottom: '56.25%', borderRadius: '8px', overflow: 'hidden', backgroundColor: '#000' }}>
                <iframe
                  key={youtubeEmbedUrl}
                  src={youtubeEmbedUrl}
                  title={filename || 'YouTube 影片播放器'}
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  allowFullScreen
                  style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', border: 'none' }}
                />
              </div>
            ) : (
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
            )}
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
    </aside>
  );
}
