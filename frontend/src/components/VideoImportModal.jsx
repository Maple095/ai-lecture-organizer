import React, { useState, useRef } from 'react';
import { apiFetch } from '../utils/api';

const MAX_VIDEO_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB

export function extractYoutubeVideoId(url) {
  if (!url || typeof url !== 'string') return null;
  const match = url.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  return match ? match[1] : null;
}

export function isVideoDocument(doc) {
  if (!doc) return false;
  const ext = (doc.file_extension || '').toLowerCase();
  const mime = (doc.mime_type || '').toLowerCase();
  return (
    ext === '.mp4' ||
    ext === '.webm' ||
    ext === '.youtube' ||
    mime.startsWith('video/') ||
    doc.source_type === 'youtube' ||
    Boolean(doc.youtube_video_id || doc.video_id || extractYoutubeVideoId(doc.external_url || doc.source_url || ''))
  );
}

export default function VideoImportModal({ isOpen, onClose, courses = [], onImportSuccess }) {
  const [tab, setTab] = useState('youtube'); // 'youtube' | 'local'
  const [youtubeUrl, setYoutubeUrl] = useState('');
  const [courseId, setCourseId] = useState('');
  const [tags, setTags] = useState('');

  const [videoFile, setVideoFile] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [stageText, setStageText] = useState('');
  const [error, setError] = useState('');
  const fileInputRef = useRef(null);

  if (!isOpen) return null;

  async function handleYoutubeSubmit(e) {
    e.preventDefault();
    setError('');
    const trimmedUrl = youtubeUrl.trim();
    if (!trimmedUrl || !extractYoutubeVideoId(trimmedUrl)) {
      setError('請輸入有效的 YouTube 影片連結（例如 https://www.youtube.com/watch?v=...）');
      return;
    }

    try {
      setSubmitting(true);
      setStageText('⏳ 正在擷取 YouTube 字幕與建立時間戳記索引...');
      const res = await apiFetch('/api/documents/video-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: trimmedUrl,
          courseId: courseId || null,
          tags: tags.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || `匯入失敗 (HTTP ${res.status})`);
      }

      setYoutubeUrl('');
      setTags('');
      setStageText('');
      if (onImportSuccess) onImportSuccess(json.data);
      onClose();
    } catch (err) {
      setStageText('');
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  function handleFileSelect(e) {
    setError('');
    const selected = e.target.files?.[0];
    if (!selected) return;
    if (selected.size > MAX_VIDEO_SIZE_BYTES) {
      setError('本機影片大小不可超過 25 MB');
      return;
    }
    const lower = selected.name.toLowerCase();
    if (!lower.endsWith('.mp4') && !lower.endsWith('.webm')) {
      setError('僅支援 .mp4 或 .webm 影片格式');
      return;
    }
    setVideoFile(selected);
  }

  async function handleLocalSubmit(e) {
    e.preventDefault();
    setError('');
    if (!videoFile) {
      setError('請先選取本機影片檔案（.mp4 / .webm）');
      return;
    }

    try {
      setSubmitting(true);
      setStageText('⏳ 正在上傳影片檔案...');

      const formData = new FormData();
      formData.append('file', videoFile);
      if (courseId) formData.append('courseId', courseId);
      if (tags.trim()) formData.append('tags', tags.trim());

      const res = await apiFetch('/api/documents/upload', {
        method: 'POST',
        body: formData,
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || `上傳失敗 (HTTP ${res.status})`);
      }

      const docId = json.data?.id;
      setStageText('🎙️ 上傳成功，正在進行語音轉文字與時間軸切分...');
      if (onImportSuccess) onImportSuccess(json.data);

      if (docId) {
        let attempts = 0;
        const pollTimer = setInterval(async () => {
          attempts += 1;
          try {
            const sr = await apiFetch(`/api/documents/${docId}`);
            if (sr.ok) {
              const sj = await sr.json();
              if (sj.data?.status === 'completed') {
                clearInterval(pollTimer);
                setVideoFile(null);
                setTags('');
                setStageText('');
                setSubmitting(false);
                if (onImportSuccess) onImportSuccess(sj.data);
                onClose();
              } else if (sj.data?.status === 'failed') {
                clearInterval(pollTimer);
                setSubmitting(false);
                setStageText('');
                setError(`語音轉文字失敗：${sj.data?.error_message || '未知錯誤'}`);
              } else if (sj.data?.processing_progress > 0) {
                setStageText(`🎙️ 語音轉文字處理中 (${sj.data.processing_progress}%)...`);
              }
            }
          } catch {
            // ignore poll error
          }
          if (attempts >= 20) {
            clearInterval(pollTimer);
            setSubmitting(false);
            onClose();
          }
        }, 1500);
      } else {
        setSubmitting(false);
        onClose();
      }
    } catch (err) {
      setSubmitting(false);
      setStageText('');
      setError(err.message);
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
        zIndex: 100,
        padding: '1rem',
      }}
      onClick={onClose}
    >
      <div
        className="card"
        style={{ width: '100%', maxWidth: '520px', maxHeight: '90vh', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
          <div>
            <h3 style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--primary)' }}>
              🎬 匯入影片（YouTube / 本機影片）
            </h3>
            <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
              自動擷取字幕或語音轉文字，並支援 AI 重點整理與時間戳記跳轉觀看。
            </p>
          </div>
          <button type="button" className="secondary" onClick={onClose} style={{ padding: '0.3rem 0.65rem' }}>
            ✕
          </button>
        </div>

        {/* 分頁切換 */}
        <div style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          backgroundColor: 'var(--surface-muted)',
          padding: '0.25rem',
          borderRadius: '8px',
          marginBottom: '1rem',
          border: '1px solid var(--border-color)',
        }}>
          <button
            type="button"
            onClick={() => { setTab('youtube'); setError(''); }}
            style={{
              padding: '0.45rem',
              borderRadius: '6px',
              fontSize: '0.84rem',
              fontWeight: 600,
              backgroundColor: tab === 'youtube' ? 'var(--bg-surface)' : 'transparent',
              color: tab === 'youtube' ? 'var(--primary)' : 'var(--text-muted)',
              boxShadow: tab === 'youtube' ? 'var(--shadow-sm)' : 'none',
            }}
          >
            ▶️ YouTube 連結
          </button>
          <button
            type="button"
            onClick={() => { setTab('local'); setError(''); }}
            style={{
              padding: '0.45rem',
              borderRadius: '6px',
              fontSize: '0.84rem',
              fontWeight: 600,
              backgroundColor: tab === 'local' ? 'var(--bg-surface)' : 'transparent',
              color: tab === 'local' ? 'var(--primary)' : 'var(--text-muted)',
              boxShadow: tab === 'local' ? 'var(--shadow-sm)' : 'none',
            }}
          >
            📹 本機影片 (.mp4 / .webm)
          </button>
        </div>

        {error && (
          <div style={{
            padding: '0.6rem 0.75rem',
            borderRadius: '8px',
            backgroundColor: 'var(--danger-bg)',
            border: '1px solid var(--danger)',
            color: 'var(--danger)',
            fontSize: '0.82rem',
            marginBottom: '0.85rem',
          }}>
            {error}
          </div>
        )}

        {stageText && (
          <div style={{
            padding: '0.6rem 0.75rem',
            borderRadius: '8px',
            backgroundColor: 'var(--primary-light)',
            border: '1px solid var(--primary-border)',
            color: 'var(--primary)',
            fontSize: '0.82rem',
            fontWeight: 600,
            marginBottom: '0.85rem',
          }}>
            {stageText}
          </div>
        )}

        {tab === 'youtube' ? (
          <form onSubmit={handleYoutubeSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, marginBottom: '0.3rem' }}>
                YouTube 影片網址 <span style={{ color: 'var(--danger)' }}>*</span>
              </label>
              <input
                type="url"
                required
                placeholder="https://www.youtube.com/watch?v=..."
                value={youtubeUrl}
                onChange={(e) => setYoutubeUrl(e.target.value)}
                style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: '8px', fontSize: '0.85rem' }}
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '0.25rem' }}>
                  課程資料夾（選填）
                </label>
                <select
                  value={courseId}
                  onChange={(e) => setCourseId(e.target.value)}
                  style={{ width: '100%', padding: '0.45rem 0.6rem', borderRadius: '8px', fontSize: '0.84rem' }}
                >
                  <option value="">未分類</option>
                  {courses.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '0.25rem' }}>
                  標籤（逗號分隔）
                </label>
                <input
                  type="text"
                  placeholder="例如：教學影片, 第4週"
                  value={tags}
                  onChange={(e) => setTags(e.target.value)}
                  style={{ width: '100%', padding: '0.45rem 0.6rem', borderRadius: '8px', fontSize: '0.84rem' }}
                />
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
              <button type="button" className="secondary" onClick={onClose} disabled={submitting}>取消</button>
              <button type="submit" className="primary" disabled={submitting}>
                {submitting ? '擷取中...' : '擷取字幕並整理'}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleLocalSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
            <div
              onClick={() => fileInputRef.current?.click()}
              style={{
                border: '2px dashed var(--border-color)',
                borderRadius: '10px',
                padding: '1.35rem',
                textAlign: 'center',
                backgroundColor: 'var(--surface-muted)',
                cursor: 'pointer',
              }}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".mp4,.webm,video/mp4,video/webm"
                onChange={handleFileSelect}
                style={{ display: 'none' }}
              />
              <div style={{ fontSize: '1.5rem', marginBottom: '0.35rem' }}>🎥</div>
              <div style={{ fontSize: '0.86rem', fontWeight: 600, color: 'var(--text-main)' }}>
                {videoFile ? videoFile.name : '點擊選取或拖曳 .mp4 / .webm 影片'}
              </div>
              <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)', marginTop: '0.2rem' }}>
                {videoFile ? `${(videoFile.size / (1024 * 1024)).toFixed(2)} MB` : '單檔上限 25 MB，上傳後自動執行語音轉文字'}
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '0.25rem' }}>
                  課程資料夾（選填）
                </label>
                <select
                  value={courseId}
                  onChange={(e) => setCourseId(e.target.value)}
                  style={{ width: '100%', padding: '0.45rem 0.6rem', borderRadius: '8px', fontSize: '0.84rem' }}
                >
                  <option value="">未分類</option>
                  {courses.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '0.25rem' }}>
                  標籤（逗號分隔）
                </label>
                <input
                  type="text"
                  placeholder="例如：錄影講義, 期中複習"
                  value={tags}
                  onChange={(e) => setTags(e.target.value)}
                  style={{ width: '100%', padding: '0.45rem 0.6rem', borderRadius: '8px', fontSize: '0.84rem' }}
                />
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
              <button type="button" className="secondary" onClick={onClose} disabled={submitting}>取消</button>
              <button type="submit" className="primary" disabled={submitting || !videoFile}>
                {submitting ? '處理中...' : '上傳並轉錄字幕'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
