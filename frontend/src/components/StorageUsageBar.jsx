import React, { useState, useEffect } from 'react';
import { apiFetch } from '../utils/api';

export default function StorageUsageBar({ refreshTrigger = 0, compact = false }) {
  const [usage, setUsage] = useState(null);

  useEffect(() => {
    let cancelled = false;
    async function loadUsage() {
      try {
        const res = await apiFetch('/api/documents/storage/usage');
        if (res.ok) {
          const json = await res.json();
          if (!cancelled && json.success) {
            setUsage(json.data);
          }
        }
      } catch {
        // ignore storage usage fetch error
      }
    }
    loadUsage();
    return () => { cancelled = true; };
  }, [refreshTrigger]);

  if (!usage) return null;

  const limitMb = Math.round((usage.dbLimitBytes || 1073741824) / (1024 * 1024));
  const usedMb = (usage.dbUsedBytes / (1024 * 1024)).toFixed(1);
  const pct = Math.min(100, Math.round((usage.dbUsedBytes / (usage.dbLimitBytes || 1073741824)) * 100));
  const isWarning = pct >= 80;

  return (
    <div style={{
      padding: compact ? '0.55rem 0.75rem' : '0.75rem 1rem',
      borderRadius: compact ? 0 : '8px',
      backgroundColor: 'var(--surface-muted)',
      borderTop: compact ? '1px solid var(--border-color)' : '1px solid var(--border-color)',
      border: compact ? undefined : '1px solid var(--border-color)',
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.72rem', marginBottom: '0.3rem' }}>
        <span style={{ fontWeight: 600, color: isWarning ? 'var(--danger)' : 'var(--text-muted)' }}>
          {isWarning ? '⚠️ 資料庫空間偏高' : '💾 資料庫空間用量'}
        </span>
        <span style={{ fontWeight: 700, color: isWarning ? 'var(--danger)' : 'var(--text-main)' }}>
          {usedMb} MB / {limitMb} MB ({pct}%)
        </span>
      </div>
      <div style={{
        width: '100%',
        height: '6px',
        backgroundColor: 'var(--border-color)',
        borderRadius: '9999px',
        overflow: 'hidden',
      }}>
        <div style={{
          width: `${Math.max(2, pct)}%`,
          height: '100%',
          backgroundColor: isWarning ? '#ea580c' : 'var(--primary)',
          transition: 'width 0.3s ease',
        }} />
      </div>
    </div>
  );
}
