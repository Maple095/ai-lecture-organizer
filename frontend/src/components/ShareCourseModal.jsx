import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch, safeParseJsonResponse } from '../utils/api';

function formatDate(value) {
  if (!value) return '永久有效';
  return new Date(value).toLocaleString('zh-TW', { dateStyle: 'medium', timeStyle: 'short' });
}

/**
 * 課程唯讀分享連結管理：建立、複製、撤銷
 * 連結只在建立當下顯示一次（伺服器只存雜湊）
 */
export default function ShareCourseModal({ course, onClose }) {
  const [shares, setShares] = useState([]);
  const [expiresInDays, setExpiresInDays] = useState('7');
  const [allowDownload, setAllowDownload] = useState(true);
  const [newLink, setNewLink] = useState('');
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const json = await safeParseJsonResponse(await apiFetch(`/api/courses/${course.id}/shares`));
      setShares(json.data.items || []);
    } catch (err) {
      setError(err.message);
    }
  }, [course.id]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleCreate() {
    try {
      setLoading(true);
      setError('');
      const res = await apiFetch(`/api/courses/${course.id}/shares`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expiresInDays: expiresInDays ? Number(expiresInDays) : null, allowDownload }),
      });
      const json = await safeParseJsonResponse(res);
      setNewLink(`${window.location.origin}${json.data.path}`);
      setCopied(false);
      load();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleRevoke(shareId) {
    try {
      await safeParseJsonResponse(await apiFetch(`/api/courses/${course.id}/shares/${shareId}`, { method: 'DELETE' }));
      load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(newLink);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div
      style={{
        position: 'fixed', inset: 0, backgroundColor: 'rgba(15, 23, 42, 0.55)', backdropFilter: 'blur(3px)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100, padding: '1rem',
      }}
      onClick={onClose}
    >
      <div
        className="card"
        role="dialog"
        aria-label="分享課程"
        style={{ width: '100%', maxWidth: '560px', maxHeight: '90vh', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
          <div>
            <h3 style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--primary)', margin: 0 }}>🔗 分享「{course.name}」</h3>
            <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', margin: '0.3rem 0 0' }}>
              拿到連結的人不用登入，就能閱讀這門課的講義（唯讀，無法修改或使用 AI 功能）。
            </p>
          </div>
          <button type="button" className="secondary" onClick={onClose} aria-label="關閉">✕</button>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap', marginTop: '1rem' }}>
          <label style={{ fontSize: '0.85rem' }}>
            有效期限{' '}
            <select value={expiresInDays} onChange={(e) => setExpiresInDays(e.target.value)}>
              <option value="1">1 天</option>
              <option value="7">7 天</option>
              <option value="30">30 天</option>
              <option value="">永久</option>
            </select>
          </label>
          <label style={{ fontSize: '0.85rem', display: 'inline-flex', gap: '0.3rem', alignItems: 'center' }}>
            <input type="checkbox" checked={allowDownload} onChange={(e) => setAllowDownload(e.target.checked)} />
            允許下載原檔
          </label>
          <button type="button" className="primary" disabled={loading} onClick={handleCreate}>
            {loading ? '建立中...' : '建立新連結'}
          </button>
        </div>

        {newLink && (
          <div style={{ marginTop: '0.85rem', padding: '0.75rem', borderRadius: '8px', backgroundColor: 'var(--primary-light)' }}>
            <div style={{ fontSize: '0.78rem', marginBottom: '0.4rem' }}>
              連結只會顯示這一次，請現在複製（遺失的話撤銷後再建立一個）：
            </div>
            <div style={{ display: 'flex', gap: '0.4rem' }}>
              <input readOnly value={newLink} onFocus={(e) => e.target.select()} style={{ flex: 1, fontSize: '0.8rem', padding: '0.4rem' }} />
              <button type="button" className="secondary" onClick={handleCopy}>{copied ? '已複製' : '複製'}</button>
            </div>
          </div>
        )}

        {error && <div style={{ color: 'var(--danger)', fontSize: '0.85rem', marginTop: '0.6rem' }}>{error}</div>}

        <h4 style={{ fontSize: '0.9rem', margin: '1.1rem 0 0.5rem' }}>已建立的連結</h4>
        {shares.length === 0 ? (
          <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>還沒有分享連結。</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
            {shares.map((s) => (
              <div
                key={s.id}
                style={{
                  display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem',
                  padding: '0.5rem 0.65rem', border: '1px solid var(--border-color)', borderRadius: '8px',
                  opacity: s.active ? 1 : 0.55, fontSize: '0.8rem',
                }}
              >
                <div>
                  <div>
                    建立於 {formatDate(s.createdAt)} · {s.active ? `到期：${formatDate(s.expiresAt)}` : s.revokedAt ? '已撤銷' : '已過期'}
                  </div>
                  <div style={{ color: 'var(--text-muted)' }}>
                    瀏覽 {s.viewCount} 次 · {s.allowDownload ? '可下載原檔' : '僅能閱讀文字'}
                  </div>
                </div>
                {s.active && (
                  <button type="button" className="secondary" style={{ color: 'var(--danger)' }} onClick={() => handleRevoke(s.id)}>
                    撤銷
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
