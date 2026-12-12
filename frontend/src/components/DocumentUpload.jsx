import React, { useState, useRef, useEffect } from 'react';
import { apiFetch } from '../utils/api';
import { readStoredAiSettings } from './AiSettingsModal';

export default function DocumentUpload({ onUploadSuccess, courses = [], selectedCourseId = 'all' }) {
  const [file, setFile] = useState(null);
  const [courseId, setCourseId] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [docCategory, setDocCategory] = useState('lecture');
  const [uploading, setUploading] = useState(false);
  const [uploadStage, setUploadStage] = useState(''); // '' | 'uploading' | 'processing' | 'done'
  const [error, setError] = useState(null);
  const [successMsg, setSuccessMsg] = useState('');
  const fileInputRef = useRef(null);

  useEffect(() => {
    if (selectedCourseId && selectedCourseId !== 'all' && selectedCourseId !== 'uncategorized') {
      setCourseId(selectedCourseId);
    } else if (selectedCourseId === 'uncategorized') {
      setCourseId('');
    }
  }, [selectedCourseId]);

  const allowedFormats = [
    '.pdf', '.docx', '.xlsx', '.pptx', '.txt', '.md', '.csv',
    '.png', '.jpg', '.jpeg', '.webp',
    '.mp4', '.webm', '.mp3', '.m4a', 'video/mp4', 'video/webm', 'audio/*'
  ];
  const mediaExtensions = ['.mp4', '.webm', '.mp3', '.m4a'];

  function handleFileChange(e) {
    setError(null);
    setSuccessMsg('');
    if (e.target.files && e.target.files[0]) {
      const selected = e.target.files[0];
      const lowerName = selected.name.toLowerCase();
      const isMedia = mediaExtensions.some((ext) => lowerName.endsWith(ext));
      const maxBytes = isMedia ? 500 * 1024 * 1024 : 10 * 1024 * 1024;
      if (selected.size > maxBytes) {
        setError(isMedia ? '影片／音訊檔案大小不可超過 500MB' : '檔案大小不可超過 10MB');
        return;
      }
      setFile(selected);
      if (/考古題|期中|期末|歷屆/.test(selected.name)) {
        setDocCategory('exam');
      } else {
        setDocCategory('lecture');
      }
    }
  }

  async function handleUpload(e) {
    e.preventDefault();
    if (!file) {
      setError('請先選取講義檔案');
      return;
    }

    try {
      setUploading(true);
      setUploadStage('uploading');
      setError(null);
      setSuccessMsg('');

      const formData = new FormData();
      formData.append('file', file);
      if (courseId) {
        formData.append('courseId', courseId);
      }
      if (tagsInput.trim()) {
        formData.append('tags', tagsInput.trim());
      }
      formData.append('docCategory', docCategory);

      const ai = readStoredAiSettings();
      const headers = {};
      if (ai?.apiKey && (ai.apiKey.startsWith('gsk_') || (ai.baseUrl || '').includes('groq.com'))) {
        headers['x-groq-api-key'] = ai.apiKey;
      }

      const res = await apiFetch('/api/documents/upload', {
        method: 'POST',
        headers,
        body: formData,
      });

      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || '上傳失敗');
      }

      const uploadedName = file.name;
      const uploadedSize = file.size;
      const isUploadedMedia = mediaExtensions.some((ext) => uploadedName.toLowerCase().endsWith(ext));
      const docId = json.data?.id;
      setFile(null);
      setTagsInput('');
      setDocCategory('lecture');
      if (fileInputRef.current) fileInputRef.current.value = '';
      if (onUploadSuccess) onUploadSuccess(json.data);

      // 追蹤背景文字擷取與 OCR／語音轉錄狀態，給予清晰階段回饋
      setUploadStage('processing');
      setSuccessMsg(
        isUploadedMedia && uploadedSize > 25 * 1024 * 1024
          ? '正在上傳並抽取教學影片音軌進行 AI 轉錄，長影片約需 1～2 分鐘，請勿關閉視窗'
          : `「${uploadedName}」已上傳，正在進行文字擷取 / OCR 辨識中...`
      );

      if (docId) {
        let attempts = 0;
        const pollTimer = setInterval(async () => {
          attempts += 1;
          try {
            const statusRes = await apiFetch(`/api/documents/${docId}`);
            if (statusRes.ok) {
              const statusJson = await statusRes.json();
              const doc = statusJson.data;
              if (doc?.status === 'completed') {
                clearInterval(pollTimer);
                setUploadStage('done');
                setSuccessMsg(`「${uploadedName}」上傳與${doc.ocr_used ? ' OCR 辨識' : '文字擷取'}完成！`);
                if (onUploadSuccess) onUploadSuccess(doc);
              } else if (doc?.status === 'failed') {
                clearInterval(pollTimer);
                setUploadStage('');
                setError(`解析失敗：${doc.error_message || '未知錯誤'}`);
              }
            }
          } catch {
            // ignore poll error
          }
          if (attempts >= 20) {
            clearInterval(pollTimer);
            setUploadStage('done');
          }
        }, 1500);
      }
    } catch (err) {
      setUploadStage('');
      setError(err.message);
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="card" style={{ marginBottom: '1.5rem' }}>
      <h3 style={{ fontSize: '1.1rem', fontWeight: 600, color: 'var(--primary)', marginBottom: '0.5rem' }}>
        📤 上傳講義或教材文件
      </h3>
      <p style={{ fontSize: '0.8125rem', color: 'var(--text-muted)', marginBottom: '1rem' }}>
        支援格式：PDF、Word (.docx)、Excel (.xlsx)、PPT (.pptx)、CSV、TXT、Markdown、圖片（上限 10MB）、影片／音訊（.mp4、.webm、.mp3、.m4a，上限 500MB）
      </p>

      {error && (
        <div style={{
          backgroundColor: 'var(--danger-bg)',
          border: '1px solid var(--danger)',
          color: 'var(--danger)',
          padding: '0.625rem 0.75rem',
          borderRadius: 'var(--radius)',
          fontSize: '0.875rem',
          marginBottom: '1rem'
        }}>
          {error}
        </div>
      )}

      {uploadStage && (
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: '0.5rem',
          fontSize: '0.78rem',
          marginBottom: '0.75rem',
          padding: '0.5rem 0.75rem',
          borderRadius: '8px',
          backgroundColor: 'var(--surface-muted)',
          border: '1px solid var(--border-color)',
        }}>
          <span style={{ fontWeight: uploadStage === 'uploading' ? 700 : 500, color: uploadStage === 'uploading' ? 'var(--primary)' : 'var(--success)' }}>
            {uploadStage === 'uploading' ? '⏳ 上傳中' : '✓ 已上傳'}
          </span>
          <span style={{ color: 'var(--text-muted)' }}>→</span>
          <span style={{ fontWeight: uploadStage === 'processing' ? 700 : 500, color: uploadStage === 'processing' ? 'var(--primary)' : uploadStage === 'done' ? 'var(--success)' : 'var(--text-muted)' }}>
            {uploadStage === 'processing' ? '🔍 文字擷取 / OCR 辨識中' : uploadStage === 'done' ? '✓ 文字擷取完成' : '文字擷取 / OCR 辨識'}
          </span>
          <span style={{ color: 'var(--text-muted)' }}>→</span>
          <span style={{ fontWeight: uploadStage === 'done' ? 700 : 400, color: uploadStage === 'done' ? 'var(--success)' : 'var(--text-muted)' }}>
            {uploadStage === 'done' ? '🎉 完成' : '完成'}
          </span>
        </div>
      )}

      {successMsg && (
        <div style={{
          backgroundColor: 'var(--success-bg)',
          border: '1px solid var(--success)',
          color: 'var(--success)',
          padding: '0.625rem 0.75rem',
          borderRadius: 'var(--radius)',
          fontSize: '0.875rem',
          marginBottom: '1rem'
        }}>
          {successMsg}
        </div>
      )}

      <form onSubmit={handleUpload} style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
        <div style={{
          border: '2px dashed var(--border-color)',
          borderRadius: 'var(--radius)',
          padding: '1.5rem',
          textAlign: 'center',
          backgroundColor: 'var(--surface-muted)',
          cursor: 'pointer'
        }}
        onClick={() => fileInputRef.current?.click()}
        >
          <input
            type="file"
            ref={fileInputRef}
            onChange={handleFileChange}
            accept={allowedFormats.join(',')}
            style={{ display: 'none' }}
          />
          <div style={{ fontSize: '1.5rem', marginBottom: '0.5rem' }}>📁</div>
          <div style={{ fontSize: '0.875rem', fontWeight: 500, color: 'var(--text-main)' }}>
            {file ? file.name : '點擊選取或拖曳檔案至此'}
          </div>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
            {file ? `(${(file.size / 1024).toFixed(1)} KB)` : '支援多格式自動分析'}
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
          <div>
            <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 500, color: 'var(--text-muted)', marginBottom: '0.25rem' }}>
              歸屬課程資料夾（選填）
            </label>
            <select
              value={courseId}
              onChange={(e) => setCourseId(e.target.value)}
              style={{
                width: '100%',
                padding: '0.45rem 0.65rem',
                borderRadius: 'var(--radius)',
                border: '1px solid var(--border-color)',
                fontSize: '0.85rem',
                backgroundColor: 'var(--bg-input)',
                color: 'var(--text-main)',
              }}
            >
              <option value="">未分類</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}{c.code ? ` (${c.code})` : ''}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 500, color: 'var(--text-muted)', marginBottom: '0.25rem' }}>
              自訂標籤（逗號分隔，選填）
            </label>
            <input
              type="text"
              placeholder="例如：期中考, 第3章, 重點整理"
              value={tagsInput}
              onChange={(e) => setTagsInput(e.target.value)}
              style={{
                width: '100%',
                padding: '0.45rem 0.65rem',
                borderRadius: 'var(--radius)',
                border: '1px solid var(--border-color)',
                fontSize: '0.85rem',
              }}
            />
          </div>
        </div>

        <div>
          <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 500, color: 'var(--text-muted)', marginBottom: '0.35rem' }}>
            文件性質（標記考古題後可啟用考點熱力圖比對與預測）
          </label>
          <div style={{ display: 'inline-flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => setDocCategory('lecture')}
              style={{
                padding: '0.4rem 0.85rem',
                borderRadius: '8px',
                fontSize: '0.82rem',
                fontWeight: docCategory === 'lecture' ? 600 : 500,
                backgroundColor: docCategory === 'lecture' ? 'var(--primary-light)' : 'var(--surface-muted)',
                color: docCategory === 'lecture' ? 'var(--primary)' : 'var(--text-main)',
                border: docCategory === 'lecture' ? '1px solid var(--primary-border)' : '1px solid var(--border-color)',
                cursor: 'pointer',
              }}
            >
              📖 一般講義
            </button>
            <button
              type="button"
              onClick={() => setDocCategory('exam')}
              style={{
                padding: '0.4rem 0.85rem',
                borderRadius: '8px',
                fontSize: '0.82rem',
                fontWeight: docCategory === 'exam' ? 600 : 500,
                backgroundColor: docCategory === 'exam' ? 'var(--warning-bg)' : 'var(--surface-muted)',
                color: docCategory === 'exam' ? 'var(--warning)' : 'var(--text-main)',
                border: docCategory === 'exam' ? '1px solid var(--warning)' : '1px solid var(--border-color)',
                cursor: 'pointer',
              }}
            >
              📝 歷屆考古題
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
          {file && (
            <button
              type="button"
              className="secondary"
              onClick={() => { setFile(null); if (fileInputRef.current) fileInputRef.current.value = ''; }}
              disabled={uploading}
            >
              取消
            </button>
          )}
          <button
            type="submit"
            className="primary"
            disabled={!file || uploading}
          >
            {uploading ? '上傳儲存中...' : '開始上傳保存'}
          </button>
        </div>
      </form>
    </div>
  );
}
