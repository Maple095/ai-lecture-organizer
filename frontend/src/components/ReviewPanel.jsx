import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch, safeParseJsonResponse } from '../utils/api';
import MarkdownRenderer from './MarkdownRenderer';

// SM-2 自評分數：重來(1) 困難(3) 良好(4) 簡單(5)
const GRADES = [
  { grade: 1, label: '忘了', hint: '明天再看', className: 'secondary' },
  { grade: 3, label: '困難', hint: '想很久才記起', className: 'secondary' },
  { grade: 4, label: '記得', hint: '', className: 'primary' },
  { grade: 5, label: '很簡單', hint: '', className: 'primary' },
];

function formatInterval(days) {
  if (days <= 1) return '1 天後';
  if (days < 30) return `${days} 天後`;
  if (days < 365) return `${Math.round(days / 30)} 個月後`;
  return `${(days / 365).toFixed(1)} 年後`;
}

export default function ReviewPanel({ refreshKey = 0 }) {
  const [stats, setStats] = useState(null);
  const [queue, setQueue] = useState([]);
  const [flipped, setFlipped] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [lastResult, setLastResult] = useState('');
  const [reviewing, setReviewing] = useState(false);

  const load = useCallback(async () => {
    try {
      setError('');
      const [statsRes, dueRes] = await Promise.all([
        apiFetch('/api/reviews/stats').then(safeParseJsonResponse),
        apiFetch('/api/reviews/due?limit=50').then(safeParseJsonResponse),
      ]);
      setStats(statsRes.data);
      setQueue(dueRes.data.items || []);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  // 其他元件加入卡片後會發出事件，這裡重新載入
  useEffect(() => {
    window.addEventListener('review-cards-changed', load);
    return () => window.removeEventListener('review-cards-changed', load);
  }, [load]);

  const current = queue[0];

  async function submitGrade(grade) {
    if (!current || loading) return;
    try {
      setLoading(true);
      const res = await apiFetch(`/api/reviews/cards/${current.id}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grade }),
      });
      const json = await safeParseJsonResponse(res);
      setLastResult(`下次複習：${formatInterval(json.data.intervalDays)}`);
      setFlipped(false);
      // 忘記的卡片放回本輪最後面再練一次
      setQueue((q) => (grade < 3 ? [...q.slice(1), { ...current }] : q.slice(1)));
      if (grade >= 3) setStats((s) => (s ? { ...s, due: Math.max(0, s.due - 1) } : s));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  if (!stats && !error) return null;

  return (
    <div className="card" style={{ marginTop: '1rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
        <h3 style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--primary)', margin: 0 }}>
          📅 間隔複習（SM-2 遺忘曲線排程）
        </h3>
        {stats && (
          <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
            今日待複習 <strong>{stats.due}</strong> 張 · 全部 {stats.total} 張 · 已熟記 {stats.mature} 張
            {stats.retentionRate !== null && ` · 近 30 天記得率 ${stats.retentionRate}%`}
          </div>
        )}
      </div>

      {error && <div style={{ color: 'var(--danger)', fontSize: '0.85rem', marginTop: '0.5rem' }}>{error}</div>}

      {stats && stats.total === 0 && (
        <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginTop: '0.75rem' }}>
          還沒有複習卡片。產生記憶卡後按「加入間隔複習」，或做測驗時答錯的題目會自動加入。
        </p>
      )}

      {stats && stats.total > 0 && !current && (
        <p style={{ fontSize: '0.9rem', marginTop: '0.75rem' }}>
          🎉 今天的複習都完成了！{lastResult && <span style={{ color: 'var(--text-muted)' }}>（{lastResult}）</span>}
        </p>
      )}

      {current && !reviewing && (
        <button type="button" className="primary" style={{ marginTop: '0.75rem' }} onClick={() => setReviewing(true)}>
          開始複習（{queue.length} 張）
        </button>
      )}

      {current && reviewing && (
        <div style={{ marginTop: '0.75rem' }}>
          <div
            role="button"
            tabIndex={0}
            onClick={() => setFlipped((f) => !f)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setFlipped((f) => !f); } }}
            style={{
              minHeight: '140px',
              padding: '1rem',
              borderRadius: '12px',
              border: '1px solid var(--border-color)',
              backgroundColor: flipped ? 'var(--primary-light)' : 'var(--surface-muted)',
              cursor: 'pointer',
              whiteSpace: 'pre-wrap',
            }}
          >
            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '0.5rem' }}>
              {current.cardType === 'quiz' ? '📕 錯題' : '🃏 記憶卡'}
              {current.sourceDoc && ` · ${current.sourceDoc}${current.pageNumber ? ` 第 ${current.pageNumber} 頁` : ''}`}
              {` · 剩 ${queue.length} 張`}
            </div>
            <MarkdownRenderer content={flipped ? current.back || '（沒有背面內容）' : current.front} />
            {!flipped && (
              <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.75rem' }}>點一下翻面看答案</div>
            )}
          </div>

          {flipped && (
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.75rem', flexWrap: 'wrap' }}>
              {GRADES.map((g) => (
                <button
                  key={g.grade}
                  type="button"
                  className={g.className}
                  disabled={loading}
                  title={g.hint}
                  onClick={() => submitGrade(g.grade)}
                  style={{ flex: '1 1 90px' }}
                >
                  {g.label}
                </button>
              ))}
            </div>
          )}
          {lastResult && (
            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.5rem' }}>{lastResult}</div>
          )}
        </div>
      )}
    </div>
  );
}
