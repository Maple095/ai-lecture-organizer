import React, { useState, useEffect, useCallback } from 'react';
import { apiFetch, getDocumentActionUrl, isVideoDocument } from '../utils/api';
import { readStoredAiSettings } from './AiSettingsModal';

export default function DocumentList({
  refreshTrigger,
  courses = [],
  selectedCourseId = 'all',
  onDocumentsChanged,
  onWatchVideo,
  onSummarizeVideo,
}) {
  const [documents, setDocuments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // 篩選與排序狀態
  const [keyword, setKeyword] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');
  const [selectedTag, setSelectedTag] = useState('');
  const [sortOption, setSortOption] = useState('created_at:DESC');

  // 單一文件分類/標籤編輯狀態
  const [editingDocId, setEditingDocId] = useState(null);
  const [editCourseId, setEditCourseId] = useState('');
  const [editTagsText, setEditTagsText] = useState('');
  const [editDocCategory, setEditDocCategory] = useState('lecture');
  const [savingMeta, setSavingMeta] = useState(false);
  const [reparsingId, setReparsingId] = useState(null);

  const loadDocuments = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);

      const [sortBy, sortOrder] = sortOption.split(':');
      const params = new URLSearchParams({
        page: '1',
        limit: '50',
        sortBy,
        sortOrder,
      });

      if (selectedCourseId && selectedCourseId !== 'all') {
        params.set('courseId', selectedCourseId);
      }
      if (appliedKeyword.trim()) {
        params.set('keyword', appliedKeyword.trim());
      }
      if (selectedTag.trim()) {
        params.set('tag', selectedTag.trim());
      }

      const res = await apiFetch(`/api/documents?${params.toString()}`);
      const json = await res.json();
      if (res.ok && json.success) {
        setDocuments(json.data.items || []);
      } else {
        setError(json.error?.message || '讀取文件列表失敗');
      }
    } catch (err) {
      setError(`連線失敗: ${err.message}`);
    } finally {
      setLoading(false);
    }
  }, [selectedCourseId, appliedKeyword, selectedTag, sortOption]);

  useEffect(() => {
    loadDocuments();
  }, [loadDocuments, refreshTrigger]);

  // 有文件解析中 (pending/processing) 時每 3 秒靜默更新進度
  const hasActive = documents.some(d => d.status === 'pending' || d.status === 'processing');
  useEffect(() => {
    if (!hasActive) return undefined;
    const timer = setInterval(async () => {
      try {
        const [sortBy, sortOrder] = sortOption.split(':');
        const params = new URLSearchParams({ page: '1', limit: '50', sortBy, sortOrder });
        if (selectedCourseId && selectedCourseId !== 'all') params.set('courseId', selectedCourseId);
        if (appliedKeyword.trim()) params.set('keyword', appliedKeyword.trim());
        if (selectedTag.trim()) params.set('tag', selectedTag.trim());
        const res = await apiFetch(`/api/documents?${params.toString()}`);
        const json = await res.json();
        if (res.ok && json.success) setDocuments(json.data.items || []);
      } catch {
        // ignore polling errors
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [hasActive, selectedCourseId, appliedKeyword, selectedTag, sortOption]);

  function handleSearchSubmit(e) {
    e.preventDefault();
    setAppliedKeyword(keyword);
  }

  function handleResetFilters() {
    setKeyword('');
    setAppliedKeyword('');
    setSelectedTag('');
    setSortOption('created_at:DESC');
  }

  function startEditMeta(doc) {
    setEditingDocId(doc.id);
    setEditCourseId(doc.course_id || '');
    setEditTagsText(Array.isArray(doc.tags) ? doc.tags.join(', ') : '');
    setEditDocCategory(doc.doc_category || 'lecture');
  }

  async function handleSaveMeta(docId) {
    try {
      setSavingMeta(true);
      const res = await apiFetch(`/api/documents/${docId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          courseId: editCourseId || null,
          tags: editTagsText,
          docCategory: editDocCategory,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        alert(json.error?.message || '更新分類與標籤失敗');
        return;
      }

      setEditingDocId(null);
      await loadDocuments();
      if (onDocumentsChanged) onDocumentsChanged();
    } catch (err) {
      alert(`更新失敗: ${err.message}`);
    } finally {
      setSavingMeta(false);
    }
  }

  async function handleDelete(id, filename) {
    if (!window.confirm(`確定要刪除講義「${filename}」嗎？此操作將同時刪除原始檔案與關聯內容。`)) {
      return;
    }

    try {
      const res = await apiFetch(`/api/documents/${id}`, { method: 'DELETE' });
      const json = await res.json();
      if (res.ok && json.success) {
        setDocuments(prev => prev.filter(doc => doc.id !== id));
        if (onDocumentsChanged) onDocumentsChanged();
      } else {
        alert(json.error?.message || '刪除失敗');
      }
    } catch (err) {
      alert(`刪除時發生錯誤: ${err.message}`);
    }
  }

  // 收集目前清單中的所有標籤供快速篩選
  const availableTags = Array.from(
    new Set(documents.flatMap(doc => (Array.isArray(doc.tags) ? doc.tags : [])))
  );

  async function handleReparse(doc) {
    if (!doc?.id) return;
    try {
      setReparsingId(doc.id);
      setError(null);
      const ai = readStoredAiSettings();
      const headers = {};
      if (ai?.apiKey && (ai.apiKey.startsWith('gsk_') || (ai.baseUrl || '').includes('groq.com'))) {
        headers['x-groq-api-key'] = ai.apiKey;
      }
      const res = await apiFetch(`/api/documents/${doc.id}/reparse`, {
        method: 'POST',
        headers,
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || json.message || '重新解析失敗');
      }
      setDocuments((prev) =>
        prev.map((d) =>
          d.id === doc.id ? { ...d, status: 'processing', error_message: null, processing_progress: 0 } : d
        )
      );
      if (onDocumentsChanged) onDocumentsChanged();
    } catch (err) {
      setError(`「${doc.original_filename}」重新解析失敗：${err.message}`);
    } finally {
      setReparsingId(null);
    }
  }

  function getStatusBadge(status, progress, errorMessage) {
    const baseStyle = {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      whiteSpace: 'nowrap',
      flexShrink: 0,
      padding: '3px 10px',
      borderRadius: '9999px',
      fontSize: '0.75rem',
      fontWeight: 600,
    };
    switch (status) {
      case 'completed':
        return <span style={{ ...baseStyle, backgroundColor: 'var(--success-bg)', color: 'var(--success)' }}>已就緒</span>;
      case 'processing':
        return <span style={{ ...baseStyle, backgroundColor: 'var(--warning-bg)', color: 'var(--warning)' }}>解析中{typeof progress === 'number' && progress > 0 ? ` ${progress}%` : ''}</span>;
      case 'failed':
      case 'error':
        return (
          <span
            title={errorMessage || '解析失敗'}
            style={{ ...baseStyle, backgroundColor: 'var(--danger-bg)', color: 'var(--danger)' }}
          >
            解析失敗
          </span>
        );
      case 'cancelled':
        return <span style={{ ...baseStyle, backgroundColor: 'var(--surface-muted)', color: 'var(--text-muted)' }}>已取消</span>;
      default:
        return <span style={{ ...baseStyle, backgroundColor: 'var(--primary-light)', color: 'var(--primary)' }}>等待處理</span>;
    }
  }

  return (
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.85rem', flexWrap: 'wrap', gap: '0.5rem' }}>
        <h3 style={{ fontSize: '1.1rem', fontWeight: 600, color: 'var(--primary)', margin: 0 }}>
          📚 我的講義與檔案列表 ({documents.length})
        </h3>
        <button className="secondary" onClick={loadDocuments} style={{ fontSize: '0.8rem' }}>
          重新整理
        </button>
      </div>

      {/* 篩選與排序工具列 */}
      <form
        onSubmit={handleSearchSubmit}
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '0.5rem',
          marginBottom: '1rem',
          padding: '0.75rem',
          backgroundColor: 'var(--surface-muted)',
          borderRadius: 'var(--radius)',
          border: '1px solid var(--border-color)',
          alignItems: 'center',
        }}
      >
        <input
          type="text"
          placeholder="搜尋檔名、標籤或內文關鍵字..."
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          style={{
            flex: '1 1 220px',
            padding: '0.4rem 0.65rem',
            borderRadius: '6px',
            border: '1px solid var(--border-color)',
            fontSize: '0.85rem',
          }}
        />
        <select
          value={selectedTag}
          onChange={(e) => setSelectedTag(e.target.value)}
          style={{
            padding: '0.4rem 0.6rem',
            borderRadius: '6px',
            border: '1px solid var(--border-color)',
            fontSize: '0.825rem',
            backgroundColor: 'var(--bg-input)',
            color: 'var(--text-main)',
          }}
        >
          <option value="">所有標籤</option>
          {selectedTag && !availableTags.includes(selectedTag) && (
            <option value={selectedTag}>{selectedTag}</option>
          )}
          {availableTags.map((t) => (
            <option key={t} value={t}>#{t}</option>
          ))}
        </select>
        <select
          value={sortOption}
          onChange={(e) => setSortOption(e.target.value)}
          style={{
            padding: '0.4rem 0.6rem',
            borderRadius: '6px',
            border: '1px solid var(--border-color)',
            fontSize: '0.825rem',
            backgroundColor: 'var(--bg-input)',
            color: 'var(--text-main)',
          }}
        >
          <option value="created_at:DESC">最新上傳</option>
          <option value="created_at:ASC">最早上傳</option>
          <option value="original_filename:ASC">檔案名稱 (A→Z)</option>
          <option value="file_size:DESC">檔案大小 (由大到小)</option>
        </select>
        <button type="submit" className="primary" style={{ fontSize: '0.8rem', padding: '0.4rem 0.8rem' }}>
          篩選
        </button>
        {(appliedKeyword || selectedTag || sortOption !== 'created_at:DESC') && (
          <button type="button" className="secondary" onClick={handleResetFilters} style={{ fontSize: '0.8rem', padding: '0.4rem 0.7rem' }}>
            重設
          </button>
        )}
      </form>

      {error && (
        <div style={{ color: 'var(--danger)', fontSize: '0.875rem', marginBottom: '1rem' }}>
          {error}
        </div>
      )}

      {loading ? (
        <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-muted)' }}>
          載入檔案中...
        </div>
      ) : documents.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '2.5rem', color: 'var(--text-muted)' }}>
          目前沒有符合條件的講義檔案。
        </div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem' }}>
            <thead>
              <tr style={{ borderBottom: '2px solid var(--border-color)', textAlign: 'left', color: 'var(--text-muted)' }}>
                <th style={{ padding: '0.75rem 0.5rem' }}>檔案名稱與分類標籤</th>
                <th style={{ padding: '0.75rem 0.5rem' }}>格式</th>
                <th style={{ padding: '0.75rem 0.5rem' }}>大小</th>
                <th style={{ padding: '0.75rem 0.5rem', minWidth: '84px', whiteSpace: 'nowrap' }}>狀態</th>
                <th style={{ padding: '0.75rem 0.5rem' }}>上傳時間</th>
                <th style={{ padding: '0.75rem 0.5rem', textAlign: 'right' }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {documents.map(doc => (
                <React.Fragment key={doc.id}>
                  <tr style={{ borderBottom: editingDocId === doc.id ? 'none' : '1px solid var(--border-color)' }}>
                    <td style={{ padding: '0.75rem 0.5rem', fontWeight: 500 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                        <span>{doc.original_filename}</span>
                        {doc.doc_category === 'exam' && (
                          <span style={{
                            fontSize: '0.7rem',
                            fontWeight: 700,
                            padding: '0.1rem 0.45rem',
                            borderRadius: '9999px',
                            backgroundColor: 'var(--warning-bg)',
                            color: 'var(--warning)',
                            border: '1px solid var(--warning)',
                          }}>
                            📝 歷屆考古題
                          </span>
                        )}
                        {(doc.doc_category === 'note' || (Array.isArray(doc.tags) && doc.tags.includes('AI學習筆記'))) && (
                          <span style={{
                            fontSize: '0.7rem',
                            fontWeight: 700,
                            padding: '0.1rem 0.45rem',
                            borderRadius: '9999px',
                            backgroundColor: 'var(--success-bg)',
                            color: 'var(--success)',
                            border: '1px solid var(--success)',
                          }}>
                            📝 AI 學習筆記
                          </span>
                        )}
                        {isVideoDocument(doc) && (
                          <span style={{
                            fontSize: '0.7rem',
                            fontWeight: 700,
                            padding: '0.1rem 0.45rem',
                            borderRadius: '9999px',
                            backgroundColor: 'var(--primary-light)',
                            color: 'var(--primary)',
                            border: '1px solid var(--primary-border)',
                          }}>
                            🎬 影片
                          </span>
                        )}
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginTop: '0.3rem', alignItems: 'center' }}>
                        <span style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.25rem',
                          fontSize: '0.72rem',
                          padding: '0.1rem 0.45rem',
                          borderRadius: '9999px',
                          backgroundColor: 'var(--surface-muted)',
                          color: 'var(--text-main)',
                          border: '1px solid var(--border-color)',
                        }}>
                          <span style={{
                            width: '7px',
                            height: '7px',
                            borderRadius: '50%',
                            backgroundColor: doc.course_color || '#94a3b8',
                            display: 'inline-block',
                          }} />
                          {doc.course_name || '未分類'}
                        </span>
                        {doc.page_count ? (
                          <span style={{ fontSize: '0.72rem', padding: '0.1rem 0.45rem', borderRadius: '9999px', backgroundColor: 'var(--surface-muted)', color: 'var(--text-main)', border: '1px solid var(--border-color)' }}>
                            {doc.page_count} {doc.file_extension === '.pptx' ? '張投影片' : '頁'}
                          </span>
                        ) : null}
                        {doc.ocr_used ? (
                          <span style={{ fontSize: '0.72rem', padding: '0.1rem 0.45rem', borderRadius: '9999px', backgroundColor: 'var(--warning-bg)', color: 'var(--warning)' }} title="此文件為掃描/圖片，已使用 OCR 辨識文字">
                            OCR
                          </span>
                        ) : null}
                        {Array.isArray(doc.tags) && doc.tags.map((tag) => (
                          <button
                            key={tag}
                            type="button"
                            onClick={() => setSelectedTag(tag)}
                            title={`依標籤「${tag}」篩選`}
                            style={{
                              fontSize: '0.72rem',
                              padding: '0.1rem 0.45rem',
                              borderRadius: '9999px',
                              backgroundColor: selectedTag === tag ? 'var(--primary)' : 'var(--primary-light)',
                              color: selectedTag === tag ? 'var(--user-bubble-text)' : 'var(--primary)',
                              border: '1px solid var(--primary-border)',
                              cursor: 'pointer',
                            }}
                          >
                            #{tag}
                          </button>
                        ))}
                      </div>
                      {(doc.status === 'failed' || doc.status === 'error') && doc.error_message && (
                        <div style={{
                          marginTop: '0.3rem',
                          fontSize: '0.72rem',
                          color: 'var(--danger)',
                          lineHeight: 1.4,
                        }}>
                          失敗原因：{doc.error_message}
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '0.75rem 0.5rem', textTransform: 'uppercase', fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                      {doc.file_extension ? doc.file_extension.replace('.', '') : '-'}
                    </td>
                    <td style={{ padding: '0.75rem 0.5rem', color: 'var(--text-muted)' }}>
                      {(doc.file_size / 1024).toFixed(1)} KB
                    </td>
                    <td style={{ padding: '0.75rem 0.5rem', minWidth: '84px', whiteSpace: 'nowrap' }}>
                      {getStatusBadge(doc.status, doc.processing_progress, doc.error_message)}
                    </td>
                    <td style={{ padding: '0.75rem 0.5rem', color: 'var(--text-muted)', fontSize: '0.8rem' }}>
                      {new Date(doc.created_at).toLocaleString('zh-TW', { hour12: false })}
                    </td>
                    <td style={{ padding: '0.75rem 0.5rem', textAlign: 'right' }}>
                      <div style={{ display: 'inline-flex', gap: '0.35rem' }}>
                        {(doc.status === 'failed' || doc.status === 'error' || doc.status === 'pending') && (
                          <button
                            type="button"
                            disabled={reparsingId === doc.id}
                            onClick={() => handleReparse(doc)}
                            style={{
                              fontSize: '0.75rem',
                              padding: '0.25rem 0.55rem',
                              backgroundColor: 'var(--danger-bg)',
                              color: 'var(--danger)',
                              border: '1px solid var(--danger)',
                              borderRadius: '4px',
                              fontWeight: 600,
                              cursor: 'pointer',
                              whiteSpace: 'nowrap',
                            }}
                            title="清除舊切片並重新執行背景解析"
                          >
                            {reparsingId === doc.id ? '重試中...' : '🔄 重新解析'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => (editingDocId === doc.id ? setEditingDocId(null) : startEditMeta(doc))}
                          style={{
                            fontSize: '0.75rem',
                            padding: '0.25rem 0.5rem',
                            backgroundColor: 'var(--surface-muted)',
                            color: 'var(--text-main)',
                            border: '1px solid var(--border-color)',
                            borderRadius: '4px',
                            cursor: 'pointer'
                          }}
                          title="編輯所屬課程與標籤"
                        >
                          分類/標籤
                        </button>
                        <a
                          href={getDocumentActionUrl(doc.id, 'download')}
                          download
                          style={{
                            fontSize: '0.75rem',
                            padding: '0.25rem 0.5rem',
                            backgroundColor: 'var(--primary-light)',
                            color: 'var(--primary)',
                            borderRadius: '4px',
                            fontWeight: 500,
                            textDecoration: 'none'
                          }}
                        >
                          下載
                        </a>
                        <button
                          type="button"
                          onClick={() => {
                            if (isVideoDocument(doc) && onWatchVideo) {
                              onWatchVideo(doc);
                            } else {
                              window.open(getDocumentActionUrl(doc.id, 'preview'), '_blank');
                            }
                          }}
                          style={{
                            fontSize: '0.75rem',
                            padding: '0.25rem 0.5rem',
                            backgroundColor: isVideoDocument(doc) ? 'var(--primary-light)' : 'var(--success-bg)',
                            color: isVideoDocument(doc) ? 'var(--primary)' : 'var(--success)',
                            border: `1px solid ${isVideoDocument(doc) ? 'var(--primary-border)' : 'var(--success)'}`,
                            borderRadius: '4px',
                            fontWeight: 500,
                            cursor: 'pointer'
                          }}
                          title={isVideoDocument(doc) ? '在線觀看影片與時間軸逐字稿' : '在新分頁在線預覽此講義檔案'}
                        >
                          {isVideoDocument(doc) ? '▶ 線上觀看' : '預覽'}
                        </button>
                        {isVideoDocument(doc) && onSummarizeVideo && (
                          <button
                            type="button"
                            onClick={() => onSummarizeVideo(doc)}
                            style={{
                              fontSize: '0.75rem',
                              padding: '0.25rem 0.5rem',
                              backgroundColor: 'var(--surface-muted)',
                              color: 'var(--primary)',
                              border: '1px solid var(--primary-border)',
                              borderRadius: '4px',
                              fontWeight: 500,
                              cursor: 'pointer'
                            }}
                            title="一鍵整理此影片重點與時間戳記"
                          >
                            ✨ 一鍵整理影片重點
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDelete(doc.id, doc.original_filename)}
                          style={{
                            fontSize: '0.75rem',
                            padding: '0.25rem 0.5rem',
                            backgroundColor: 'var(--danger-bg)',
                            color: 'var(--danger)',
                            border: 'none',
                            borderRadius: '4px',
                            cursor: 'pointer'
                          }}
                        >
                          刪除
                        </button>
                      </div>
                    </td>
                  </tr>
                  {editingDocId === doc.id && (
                    <tr style={{ borderBottom: '1px solid var(--border-color)', backgroundColor: 'var(--surface-muted)' }}>
                      <td colSpan={6} style={{ padding: '0.65rem 0.75rem' }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
                          <select
                            value={editCourseId}
                            onChange={(e) => setEditCourseId(e.target.value)}
                            style={{
                              padding: '0.35rem 0.6rem',
                              borderRadius: '6px',
                              border: '1px solid var(--border-color)',
                              fontSize: '0.8rem',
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
                          <select
                            value={editDocCategory}
                            onChange={(e) => setEditDocCategory(e.target.value)}
                            style={{
                              padding: '0.35rem 0.6rem',
                              borderRadius: '6px',
                              border: '1px solid var(--border-color)',
                              fontSize: '0.8rem',
                              backgroundColor: 'var(--bg-input)',
                              color: 'var(--text-main)',
                            }}
                          >
                            <option value="lecture">📖 一般講義</option>
                            <option value="exam">📝 歷屆考古題</option>
                            <option value="note">📝 AI 學習筆記</option>
                          </select>
                          <input
                            type="text"
                            placeholder="標籤（以逗號分隔）"
                            value={editTagsText}
                            onChange={(e) => setEditTagsText(e.target.value)}
                            style={{
                              flex: '1 1 220px',
                              padding: '0.35rem 0.6rem',
                              borderRadius: '6px',
                              border: '1px solid var(--border-color)',
                              fontSize: '0.8rem',
                            }}
                          />
                          <button
                            type="button"
                            className="primary"
                            disabled={savingMeta}
                            onClick={() => handleSaveMeta(doc.id)}
                            style={{ fontSize: '0.78rem', padding: '0.35rem 0.75rem' }}
                          >
                            {savingMeta ? '儲存中...' : '儲存'}
                          </button>
                          <button
                            type="button"
                            className="secondary"
                            onClick={() => setEditingDocId(null)}
                            style={{ fontSize: '0.78rem', padding: '0.35rem 0.75rem' }}
                          >
                            取消
                          </button>
                        </div>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
