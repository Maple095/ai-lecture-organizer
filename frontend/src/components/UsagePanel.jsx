import React, { useEffect, useState } from 'react';
import { apiFetch, safeParseJsonResponse } from '../utils/api';

const FEATURE_LABELS = {
  chat: 'AI 問答',
  study_notes: '學習筆記',
  quiz: '隨堂測驗',
  flashcards: '記憶卡',
  heatmap: '考點熱力圖',
  exam_predict: '考題預測',
  concept_graph: '知識圖譜',
  cheatsheet: '考前大抄',
};

function formatBytes(bytes) {
  if (!bytes) return '0 MB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function Meter({ value, max, label }) {
  const pct = max ? Math.min(100, Math.round((value / max) * 100)) : 0;
  const color = pct >= 90 ? 'var(--danger)' : pct >= 70 ? '#f59e0b' : 'var(--primary)';
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', marginBottom: '0.3rem' }}>
        <span>{label}</span>
        <span style={{ color: 'var(--text-muted)' }}>{max ? `${pct}%` : '不限'}</span>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        style={{ height: '8px', borderRadius: '9999px', backgroundColor: 'var(--surface-muted)', overflow: 'hidden' }}
      >
        <div style={{ width: `${max ? pct : 0}%`, height: '100%', backgroundColor: color, borderRadius: '9999px' }} />
      </div>
    </div>
  );
}

/** 使用量儀表板：儲存空間、今日 AI 額度、近 30 天使用趨勢 */
export default function UsagePanel({ refreshTrigger = 0 }) {
  const [usage, setUsage] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    apiFetch('/api/usage')
      .then(safeParseJsonResponse)
      .then((json) => setUsage(json.data))
      .catch((err) => setError(err.message));
  }, [refreshTrigger]);

  if (error) return null;
  if (!usage) return null;

  const { storage, ai } = usage;
  const days = ai.last30Days || [];
  const maxCalls = Math.max(1, ...days.map((d) => d.calls));
  const totalCalls = days.reduce((s, d) => s + d.calls, 0);

  return (
    <div className="card" style={{ marginBottom: '1.5rem' }}>
      <h3 style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--primary)', margin: '0 0 0.85rem' }}>📊 使用量</h3>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '1rem' }}>
        <div>
          <Meter value={storage.usedBytes} max={storage.quotaBytes} label="儲存空間" />
          <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.35rem' }}>
            {formatBytes(storage.usedBytes)}
            {storage.quotaBytes ? ` / ${formatBytes(storage.quotaBytes)}` : ''} · {storage.documents} 份講義
          </div>
        </div>
        <div>
          <Meter value={ai.todayServerKeyCalls} max={ai.dailyServerKeyQuota} label="今日 AI 額度（伺服器金鑰）" />
          <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.35rem' }}>
            {ai.dailyServerKeyQuota
              ? `已用 ${ai.todayServerKeyCalls} / ${ai.dailyServerKeyQuota} 次，每天 00:00 重置；自帶 API Key 不受限`
              : `今日已用 ${ai.todayServerKeyCalls} 次`}
          </div>
        </div>
      </div>

      <div style={{ marginTop: '1.1rem' }}>
        <div style={{ fontSize: '0.8rem', marginBottom: '0.4rem' }}>近 30 天 AI 使用 {totalCalls} 次</div>
        {days.length === 0 ? (
          <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>還沒有使用紀錄。</div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: '3px', height: '60px' }} aria-label="每日 AI 使用次數">
            {days.map((d) => (
              <div
                key={d.day}
                title={`${d.day}：${d.calls} 次`}
                style={{
                  flex: 1,
                  maxWidth: '18px',
                  height: `${Math.max(4, (d.calls / maxCalls) * 100)}%`,
                  backgroundColor: 'var(--primary)',
                  borderRadius: '3px 3px 0 0',
                  opacity: 0.85,
                }}
              />
            ))}
          </div>
        )}
        {ai.byFeature?.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginTop: '0.6rem' }}>
            {ai.byFeature.map((f) => (
              <span
                key={f.feature}
                style={{
                  fontSize: '0.72rem', padding: '0.15rem 0.5rem', borderRadius: '9999px',
                  border: '1px solid var(--border-color)', backgroundColor: 'var(--surface-muted)',
                }}
              >
                {FEATURE_LABELS[f.feature] || f.feature} {f.calls}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
