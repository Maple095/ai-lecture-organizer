import React, { useState, useEffect, useMemo } from 'react';
import { apiFetch } from '../utils/api';

export default function ImportLectureModal({
  isOpen,
  onClose,
  notebookId,
  activePageId = null,
  courses = [],
  onImportSuccess,
}) {
  const [documents, setDocuments] = useState([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const [filterCourseId, setFilterCourseId] = useState('all');
  const [keyword, setKeyword] = useState('');
  const [selectedDocId, setSelectedDocId] = useState('');

  const [insertMode, setInsertMode] = useState('pages'); // 'pages' | 'canvas_card'
  const [rangeMode, setRangeMode] = useState('all'); // 'all' | 'custom'
  const [startPage, setStartPage] = useState(1);
  const [endPage, setEndPage] = useState(5);
  const [cardPage, setCardPage] = useState(1);

  useEffect(() => {
    if (!isOpen) return;
    setError('');
    async function loadDocs() {
      try {
        setLoading(true);
        const res = await apiFetch('/api/documents?page=1&limit=100');
        const json = await res.json();
        if (res.ok && json.success) {
          const completed = (json.data?.items || []).filter((d) => d.status === 'completed');
          setDocuments(completed);
          if (completed.length > 0) {
            setSelectedDocId((prev) => (completed.some((d) => d.id === prev) ? prev : completed[0].id));
          }
        }
      } catch (err) {
        setError(err.message);
      } finally {
        setLoading(false);
      }
    }
    loadDocs();
  }, [isOpen]);

  const filteredDocs = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return documents.filter((d) => {
      if (filterCourseId !== 'all') {
        if (filterCourseId === 'uncategorized' && d.course_id) return false;
        if (filterCourseId !== 'uncategorized' && d.course_id !== filterCourseId) return false;
      }
      if (kw && !(d.original_filename || '').toLowerCase().includes(kw)) {
        return false;
      }
      return true;
    });
  }, [documents, filterCourseId, keyword]);

  const selectedDoc = documents.find((d) => d.id === selectedDocId) || null;
  const maxPages = Math.max(1, Number(selectedDoc?.page_count) || 1);

  useEffect(() => {
    if (selectedDoc) {
      const total = Math.max(1, Number(selectedDoc.page_count) || 1);
      setStartPage(1);
      setEndPage(Math.min(total, 5));
      setCardPage(1);
    }
  }, [selectedDocId]);

  if (!isOpen) return null;

  async function handleSubmit(e) {
    e.preventDefault();
    if (!notebookId || !selectedDocId) return;

    let pageNumbers = [];
    if (insertMode === 'pages') {
      if (rangeMode === 'all') {
        pageNumbers = Array.from({ length: maxPages }, (_, idx) => idx + 1);
      } else {
        const s = Math.max(1, Math.min(maxPages, Number(startPage) || 1));
        const ePage = Math.max(s, Math.min(maxPages, Number(endPage) || s));
        for (let p = s; p <= ePage; p++) {
          pageNumbers.push(p);
        }
      }
    } else {
      pageNumbers = [Math.max(1, Math.min(maxPages, Number(cardPage) || 1))];
    }

    try {
      setSubmitting(true);
      setError('');
      const res = await apiFetch(`/api/notebooks/${notebookId}/import-document`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          documentId: selectedDocId,
          pageNumbers,
          insertMode,
          targetPageId: activePageId,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || '匯入講義至筆記本失敗');
      }
      if (onImportSuccess) onImportSuccess(json.data);
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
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
        zIndex: 130,
        padding: '1rem',
      }}
      onClick={onClose}
    >
      <div
        className="card"
        style={{ width: '100%', maxWidth: '580px', maxHeight: '90vh', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.85rem' }}>
          <h4 style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--primary)', margin: 0 }}>
            📄 匯入已上傳講義至手寫筆記本
          </h4>
          <button type="button" className="secondary" onClick={onClose} style={{ padding: '0.22rem 0.55rem' }}>✕</button>
        </div>

        {error && (
          <div style={{
            fontSize: '0.8rem',
            color: 'var(--danger)',
            backgroundColor: 'var(--danger-bg)',
            padding: '0.5rem 0.7rem',
            borderRadius: '6px',
            marginBottom: '0.75rem',
          }}>
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          {/* 篩選與搜尋 */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
            <select
              value={filterCourseId}
              onChange={(e) => setFilterCourseId(e.target.value)}
              style={{
                padding: '0.4rem 0.6rem',
                borderRadius: '8px',
                border: '1px solid var(--border-color)',
                backgroundColor: 'var(--bg-input)',
                color: 'var(--text-main)',
                fontSize: '0.82rem',
              }}
            >
              <option value="all">全部課程講義</option>
              <option value="uncategorized">未分類</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
            <input
              type="text"
              placeholder="🔍 搜尋講義檔名..."
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              style={{ padding: '0.4rem 0.65rem', fontSize: '0.82rem' }}
            />
          </div>

          {/* 講義列表 */}
          <div style={{
            maxHeight: '185px',
            overflowY: 'auto',
            border: '1px solid var(--border-color)',
            borderRadius: '8px',
            padding: '0.4rem',
            backgroundColor: 'var(--surface-muted)',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.3rem',
          }}>
            {loading ? (
              <div style={{ padding: '1rem', textAlign: 'center', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                載入講義清單中...
              </div>
            ) : filteredDocs.length === 0 ? (
              <div style={{ padding: '1rem', textAlign: 'center', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                找不到符合條件的已完成講義。
              </div>
            ) : (
              filteredDocs.map((doc) => {
                const isSelected = doc.id === selectedDocId;
                return (
                  <div
                    key={doc.id}
                    onClick={() => setSelectedDocId(doc.id)}
                    style={{
                      padding: '0.45rem 0.65rem',
                      borderRadius: '6px',
                      cursor: 'pointer',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '0.5rem',
                      backgroundColor: isSelected ? 'var(--primary-light)' : 'var(--surface-color)',
                      border: isSelected ? '1px solid var(--primary)' : '1px solid var(--border-color)',
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-main)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {doc.original_filename}
                      </div>
                      <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                        {doc.course_name || '未分類'} · {(doc.file_extension || '').toUpperCase().replace('.', '')}
                      </div>
                    </div>
                    <span style={{
                      fontSize: '0.72rem',
                      fontWeight: 600,
                      padding: '0.12rem 0.45rem',
                      borderRadius: '9999px',
                      backgroundColor: 'var(--surface-muted)',
                      color: 'var(--text-muted)',
                      flexShrink: 0,
                    }}>
                      {doc.page_count || 1} 頁
                    </span>
                  </div>
                );
              })
            )}
          </div>

          {/* 匯入方式選擇 */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
            <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-muted)' }}>
              選擇匯入方式：
            </div>

            <label style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: '0.5rem',
              padding: '0.6rem 0.75rem',
              borderRadius: '8px',
              border: insertMode === 'pages' ? '1.5px solid var(--primary)' : '1px solid var(--border-color)',
              backgroundColor: insertMode === 'pages' ? 'var(--primary-light)' : 'var(--surface-muted)',
              cursor: 'pointer',
            }}>
              <input
                type="radio"
                name="insertMode"
                checked={insertMode === 'pages'}
                onChange={() => setInsertMode('pages')}
                style={{ marginTop: '0.2rem' }}
              />
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: '0.84rem', fontWeight: 700, color: 'var(--text-main)' }}>
                  1. 作為筆記分頁底圖（推薦）
                </div>
                <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)', marginTop: '0.15rem' }}>
                  將講義每一頁高畫質渲染於畫布底層，可直接在原圖上用鋼筆與螢光筆書寫。
                </div>

                {insertMode === 'pages' && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginTop: '0.55rem', flexWrap: 'wrap' }}>
                    <select
                      value={rangeMode}
                      onChange={(e) => setRangeMode(e.target.value)}
                      style={{
                        padding: '0.3rem 0.5rem',
                        borderRadius: '6px',
                        border: '1px solid var(--border-color)',
                        backgroundColor: 'var(--bg-input)',
                        color: 'var(--text-main)',
                        fontSize: '0.78rem',
                      }}
                    >
                      <option value="all">全部頁面（1 ～ {maxPages} 頁）</option>
                      <option value="custom">指定頁碼範圍</option>
                    </select>

                    {rangeMode === 'custom' && (
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.78rem' }}>
                        <span>第</span>
                        <input
                          type="number"
                          min={1}
                          max={maxPages}
                          value={startPage}
                          onChange={(e) => setStartPage(Number(e.target.value))}
                          style={{ width: '58px', padding: '0.25rem 0.4rem', fontSize: '0.78rem' }}
                        />
                        <span>～</span>
                        <input
                          type="number"
                          min={1}
                          max={maxPages}
                          value={endPage}
                          onChange={(e) => setEndPage(Number(e.target.value))}
                          style={{ width: '58px', padding: '0.25rem 0.4rem', fontSize: '0.78rem' }}
                        />
                        <span>頁</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </label>

            <label style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: '0.5rem',
              padding: '0.6rem 0.75rem',
              borderRadius: '8px',
              border: insertMode === 'canvas_card' ? '1.5px solid var(--primary)' : '1px solid var(--border-color)',
              backgroundColor: insertMode === 'canvas_card' ? 'var(--primary-light)' : 'var(--surface-muted)',
              cursor: 'pointer',
            }}>
              <input
                type="radio"
                name="insertMode"
                checked={insertMode === 'canvas_card'}
                onChange={() => setInsertMode('canvas_card')}
                style={{ marginTop: '0.2rem' }}
              />
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: '0.84rem', fontWeight: 700, color: 'var(--text-main)' }}>
                  2. 插入目前畫布作為可拖曳卡片
                </div>
                <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)', marginTop: '0.15rem' }}>
                  將講義頁面縮圖與重點摘要插入目前頁面中，方便在旁手寫補充。
                </div>

                {insertMode === 'canvas_card' && (
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', marginTop: '0.5rem', fontSize: '0.78rem' }}>
                    <span>擷取頁碼：第</span>
                    <input
                      type="number"
                      min={1}
                      max={maxPages}
                      value={cardPage}
                      onChange={(e) => setCardPage(Number(e.target.value))}
                      style={{ width: '64px', padding: '0.25rem 0.4rem', fontSize: '0.78rem' }}
                    />
                    <span>頁</span>
                  </div>
                )}
              </div>
            </label>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
            <button type="button" className="secondary" onClick={onClose}>取消</button>
            <button type="submit" className="primary" disabled={!selectedDocId || submitting}>
              {submitting ? '匯入中...' : '確認匯入'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
