import React, { useRef, useState } from 'react';
import MindMapView from './MindMapView';
import { apiFetch, safeParseJsonResponse } from '../utils/api';

/** 與後端 studyMapToMarkdown 相同格式，存成學習筆記用 */
function toMarkdown({ title, mindmap, tables }) {
  const lines = [`# ${title}`, '', '## 心智圖大綱', ''];
  const walk = (node, depth) => {
    const refs = node.sources?.length ? ` ${node.sources.map((s) => `[來源 ${s}]`).join(' ')}` : '';
    lines.push(`${'  '.repeat(depth)}- **${node.label}**${node.note ? `：${node.note}` : ''}${refs}`);
    node.children.forEach((c) => walk(c, depth + 1));
  };
  walk(mindmap, 0);
  const esc = (v) => String(v).replace(/\|/g, '\\|');
  tables.forEach((t) => {
    lines.push('', `## ${t.title}`, '', `| ${t.columns.map(esc).join(' | ')} |`, `| ${t.columns.map(() => '---').join(' | ')} |`);
    t.rows.forEach((r) => lines.push(`| ${r.map(esc).join(' | ')} |`));
    if (t.sources?.length) lines.push('', t.sources.map((s) => `[來源 ${s}]`).join(' '));
  });
  return lines.join('\n');
}

async function svgToPngBlob(svg) {
  const clone = svg.cloneNode(true);
  clone.querySelectorAll('[data-export-hide="true"]').forEach((el) => el.remove());
  const width = Number(svg.getAttribute('width'));
  const height = Number(svg.getAttribute('height'));
  const xml = new XMLSerializer().serializeToString(clone);
  const url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });
    const scale = 2;
    const canvas = document.createElement('canvas');
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0);
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  } finally {
    URL.revokeObjectURL(url);
  }
}

function SourceChips({ sources, citations, onOpenSource }) {
  if (!sources?.length) return null;
  return (
    <span style={{ display: 'inline-flex', gap: '0.25rem', flexWrap: 'wrap' }}>
      {sources.map((s) => {
        const c = citations.find((x) => x.citationIndex === s);
        return (
          <button
            key={s}
            type="button"
            className="secondary"
            onClick={() => c && onOpenSource(c)}
            title={c ? `${c.filename}${c.pageNumber ? ` 第 ${c.pageNumber} 頁` : ''}` : ''}
            style={{ fontSize: '0.7rem', padding: '0.05rem 0.45rem' }}
          >
            來源 {s}
          </button>
        );
      })}
    </span>
  );
}

/**
 * 心智圖＋重點表格結果面板
 */
export default function StudyMapPanel({ data, onOpenSource, onSaved }) {
  const svgRef = useRef(null);
  const [tab, setTab] = useState('mindmap');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [selected, setSelected] = useState(null);
  const [fit, setFit] = useState(true);

  const citations = data.citations || [];

  function handleNodeClick(node) {
    setSelected(node);
    const first = citations.find((c) => c.citationIndex === node.sources[0]);
    if (first) onOpenSource(first, [node.label, node.note].filter(Boolean).join('：'));
  }

  async function handleDownloadPng() {
    if (!svgRef.current) return;
    try {
      const blob = await svgToPngBlob(svgRef.current);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${data.title || '心智圖'}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (err) {
      setNotice(`下載失敗：${err.message}`);
    }
  }

  async function handleSaveNote() {
    try {
      setSaving(true);
      const res = await apiFetch('/api/chat/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: `${data.title} - 心智圖與表格`, content: toMarkdown(data), sources: citations }),
      });
      await safeParseJsonResponse(res);
      setNotice('已存成學習筆記');
      onSaved?.();
    } catch (err) {
      setNotice(`儲存失敗：${err.message}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="card" style={{ marginTop: '1rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
        <h3 style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--primary)', margin: 0 }}>🧠 {data.title}</h3>
        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
          {notice && <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{notice}</span>}
          <button type="button" className={tab === 'mindmap' ? 'primary' : 'secondary'} onClick={() => setTab('mindmap')} style={{ fontSize: '0.8rem' }}>
            心智圖
          </button>
          <button type="button" className={tab === 'tables' ? 'primary' : 'secondary'} onClick={() => setTab('tables')} style={{ fontSize: '0.8rem' }}>
            重點表格（{data.tables.length}）
          </button>
          {tab === 'mindmap' && (
            <>
              <button type="button" className="secondary" onClick={() => setFit((f) => !f)} style={{ fontSize: '0.8rem' }}>
                {fit ? '🔍 實際大小' : '↔️ 符合寬度'}
              </button>
              <button type="button" className="secondary" onClick={handleDownloadPng} style={{ fontSize: '0.8rem' }}>⬇️ 下載 PNG</button>
            </>
          )}
          <button type="button" className="secondary" disabled={saving} onClick={handleSaveNote} style={{ fontSize: '0.8rem' }}>
            {saving ? '儲存中...' : '💾 存成筆記'}
          </button>
        </div>
      </div>

      {tab === 'mindmap' && (
        <>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', margin: '0.5rem 0' }}>
            點 ± 展開或收合分支；點有 📎 的節點可以跳到講義原文出處。
          </div>
          <div style={{ overflow: 'auto', border: '1px solid var(--border-color)', borderRadius: '10px', background: '#ffffff', maxHeight: '70vh' }}>
            <MindMapView ref={svgRef} root={data.mindmap} onNodeClick={handleNodeClick} fit={fit} />
          </div>
          {selected?.note && (
            <div style={{ fontSize: '0.82rem', marginTop: '0.5rem' }}>
              <strong>{selected.label}</strong>：{selected.note}
            </div>
          )}
        </>
      )}

      {tab === 'tables' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', marginTop: '0.75rem' }}>
          {data.tables.length === 0 && <div style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>這次沒有產生表格，可以再生成一次。</div>}
          {data.tables.map((t, ti) => (
            <div key={ti}>
              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginBottom: '0.4rem', flexWrap: 'wrap' }}>
                <strong style={{ fontSize: '0.92rem' }}>{t.title}</strong>
                <SourceChips sources={t.sources} citations={citations} onOpenSource={onOpenSource} />
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: '0.85rem' }}>
                  <thead>
                    <tr>
                      {t.columns.map((c, ci) => (
                        <th key={ci} style={{ textAlign: 'left', padding: '0.45rem 0.6rem', background: 'var(--primary-light)', color: 'var(--primary)', border: '1px solid var(--border-color)' }}>
                          {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {t.rows.map((r, ri) => (
                      <tr key={ri}>
                        {r.map((cell, ci) => (
                          <td key={ci} style={{ padding: '0.45rem 0.6rem', border: '1px solid var(--border-color)', fontWeight: ci === 0 ? 600 : 400, verticalAlign: 'top' }}>
                            {cell}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
