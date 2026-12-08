import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { apiFetch } from '../utils/api';
import { readStoredAiSettings } from './AiSettingsModal';
import RightPreviewDrawer from './RightPreviewDrawer';

const CATEGORY_PALETTE = [
  '#2563eb', // blue
  '#7c3aed', // violet
  '#059669', // emerald
  '#0891b2', // cyan
  '#d97706', // amber
  '#db2777', // pink
];

function getCategoryColor(category, categoryIndexMap) {
  if (!categoryIndexMap.has(category)) {
    categoryIndexMap.set(category, categoryIndexMap.size);
  }
  const idx = categoryIndexMap.get(category);
  return CATEGORY_PALETTE[idx % CATEGORY_PALETTE.length];
}

/**
 * 純 JS 輕量力導向佈局：依節點數量與連線關係計算無外部套件衝突的座標
 */
function computeInitialLayout(nodes, edges, width = 900, height = 560) {
  const pos = {};
  const n = nodes.length;
  if (n === 0) return pos;

  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.min(width, height) * 0.34;

  nodes.forEach((node, i) => {
    const angle = (2 * Math.PI * i) / n - Math.PI / 2;
    pos[node.id] = {
      x: cx + radius * Math.cos(angle),
      y: cy + radius * Math.sin(angle),
    };
  });

  // 簡易力導向迭代（排斥力 + 邊彈簧吸引力）
  const iterations = 70;
  const k = Math.sqrt((width * height) / Math.max(1, n)) * 0.85;

  for (let iter = 0; iter < iterations; iter++) {
    const disp = {};
    nodes.forEach((node) => {
      disp[node.id] = { x: 0, y: 0 };
    });

    // 節點間排斥力
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const u = nodes[i].id;
        const v = nodes[j].id;
        const dx = pos[u].x - pos[v].x;
        const dy = pos[u].y - pos[v].y;
        const dist = Math.max(12, Math.hypot(dx, dy));
        const force = (k * k) / dist;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        disp[u].x += fx;
        disp[u].y += fy;
        disp[v].x -= fx;
        disp[v].y -= fy;
      }
    }

    // 連線吸引力
    for (const edge of edges) {
      if (!pos[edge.source] || !pos[edge.target]) continue;
      const dx = pos[edge.source].x - pos[edge.target].x;
      const dy = pos[edge.source].y - pos[edge.target].y;
      const dist = Math.max(12, Math.hypot(dx, dy));
      const force = (dist * dist) / (k * 1.4);
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      disp[edge.source].x -= fx;
      disp[edge.source].y -= fy;
      disp[edge.target].x += fx;
      disp[edge.target].y += fy;
    }

    // 向中心微弱重力，避免漂移過遠
    const step = Math.max(4, 28 * (1 - iter / iterations));
    nodes.forEach((node) => {
      const id = node.id;
      disp[id].x += (cx - pos[id].x) * 0.04;
      disp[id].y += (cy - pos[id].y) * 0.04;
      const d = Math.max(1, Math.hypot(disp[id].x, disp[id].y));
      pos[id].x = Math.min(width - 70, Math.max(70, pos[id].x + (disp[id].x / d) * Math.min(d, step)));
      pos[id].y = Math.min(height - 60, Math.max(60, pos[id].y + (disp[id].y / d) * Math.min(d, step)));
    });
  }

  return pos;
}

export default function ConceptGraphView({ courses = [] }) {
  const [selectedCourseId, setSelectedCourseId] = useState('all');
  const [searchKeyword, setSearchKeyword] = useState('');
  const [nodes, setNodes] = useState([]);
  const [edges, setEdges] = useState([]);
  const [positions, setPositions] = useState({});
  const [updatedAt, setUpdatedAt] = useState(null);

  const [loading, setLoading] = useState(false);
  const [building, setBuilding] = useState(false);
  const [error, setError] = useState('');
  const [selectedNode, setSelectedNode] = useState(null);
  const [previewState, setPreviewState] = useState(null);

  // 畫布平移與縮放狀態
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragStateRef = useRef(null); // { type: 'node'|'pan', nodeId?, startX, startY, origX, origY }
  const svgRef = useRef(null);

  const loadGraph = useCallback(async (courseId) => {
    try {
      setLoading(true);
      setError('');
      const qs = courseId && courseId !== 'all' ? `?courseId=${encodeURIComponent(courseId)}` : '';
      const res = await apiFetch(`/api/analytics/graph${qs}`);
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || '載入知識圖譜失敗');
      }
      const fetchedNodes = json.data?.nodes || [];
      const fetchedEdges = json.data?.edges || [];
      setNodes(fetchedNodes);
      setEdges(fetchedEdges);
      setUpdatedAt(json.data?.updatedAt || null);
      setPositions(computeInitialLayout(fetchedNodes, fetchedEdges));
      setSelectedNode(null);
      setZoom(1);
      setPan({ x: 0, y: 0 });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadGraph(selectedCourseId);
  }, [selectedCourseId, loadGraph]);

  async function handleBuildGraph() {
    try {
      setBuilding(true);
      setError('');
      const aiSettings = readStoredAiSettings();
      const res = await apiFetch('/api/analytics/graph/build', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          courseId: selectedCourseId !== 'all' ? selectedCourseId : null,
          apiKey: aiSettings.apiKey || undefined,
          baseUrl: aiSettings.baseUrl || undefined,
          model: aiSettings.model || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || 'AI 建置知識圖譜失敗');
      }
      const builtNodes = json.data?.nodes || [];
      const builtEdges = json.data?.edges || [];
      setNodes(builtNodes);
      setEdges(builtEdges);
      setUpdatedAt(json.data?.updatedAt || new Date().toISOString());
      setPositions(computeInitialLayout(builtNodes, builtEdges));
      setSelectedNode(null);
      setZoom(1);
      setPan({ x: 0, y: 0 });
    } catch (err) {
      setError(err.message);
    } finally {
      setBuilding(false);
    }
  }

  const categoryColorMap = useMemo(() => {
    const map = new Map();
    const colorByCat = {};
    nodes.forEach((n) => {
      const cat = n.category || '一般講義';
      colorByCat[cat] = getCategoryColor(cat, map);
    });
    return colorByCat;
  }, [nodes]);

  const trimmedKeyword = searchKeyword.trim().toLowerCase();
  const matchedNodeIds = useMemo(() => {
    if (!trimmedKeyword) return null;
    const set = new Set();
    nodes.forEach((n) => {
      const haystack = `${n.label || ''} ${n.summary || ''} ${n.category || ''}`.toLowerCase();
      if (haystack.includes(trimmedKeyword)) set.add(n.id);
    });
    return set;
  }, [nodes, trimmedKeyword]);

  function handleCanvasPointerDown(e) {
    if (e.target.closest('[data-graph-node="true"]')) return;
    dragStateRef.current = {
      type: 'pan',
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
    };
  }

  function handleNodePointerDown(e, node) {
    e.stopPropagation();
    const pos = positions[node.id] || { x: 450, y: 280 };
    dragStateRef.current = {
      type: 'node',
      nodeId: node.id,
      startX: e.clientX,
      startY: e.clientY,
      origX: pos.x,
      origY: pos.y,
      moved: false,
    };
  }

  function handlePointerMove(e) {
    const drag = dragStateRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      drag.moved = true;
    }

    if (drag.type === 'pan') {
      setPan({ x: drag.origX + dx, y: drag.origY + dy });
    } else if (drag.type === 'node') {
      setPositions((prev) => ({
        ...prev,
        [drag.nodeId]: {
          x: drag.origX + dx / zoom,
          y: drag.origY + dy / zoom,
        },
      }));
    }
  }

  function handlePointerUp() {
    dragStateRef.current = null;
  }

  function handleWheel(e) {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    setZoom((prev) => Math.min(2.4, Math.max(0.45, Number((prev * factor).toFixed(2)))));
  }

  const relatedLinks = useMemo(() => {
    if (!selectedNode) return [];
    const nodeMap = new Map(nodes.map((n) => [n.id, n]));
    return edges
      .filter((e) => e.source === selectedNode.id || e.target === selectedNode.id)
      .map((e) => {
        const isOutgoing = e.source === selectedNode.id;
        const otherId = isOutgoing ? e.target : e.source;
        const otherNode = nodeMap.get(otherId);
        return otherNode
          ? {
            direction: isOutgoing ? '→' : '←',
            relation: e.relation,
            node: otherNode,
          }
          : null;
      })
      .filter(Boolean);
  }, [selectedNode, nodes, edges]);

  return (
    <div style={{ display: 'flex', flex: 1, minHeight: 'calc(100vh - 61px)', overflow: 'hidden', backgroundColor: 'var(--bg-color)' }}>
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, position: 'relative' }}>
        {/* 頂部工具列 */}
        <div style={{
          padding: '0.75rem 1rem',
          backgroundColor: 'var(--surface-color)',
          borderBottom: '1px solid var(--border-color)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.75rem',
          flexWrap: 'wrap',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
            <h2 style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--text-main)', margin: 0 }}>
              🕸️ 跨課程知識關聯圖譜
            </h2>
            <select
              value={selectedCourseId}
              onChange={(e) => setSelectedCourseId(e.target.value)}
              style={{
                padding: '0.38rem 0.65rem',
                borderRadius: '8px',
                border: '1px solid var(--border-color)',
                backgroundColor: 'var(--bg-input)',
                color: 'var(--text-main)',
                fontSize: '0.82rem',
              }}
            >
              <option value="all">全部課程（跨課程總覽）</option>
              <option value="uncategorized">未分類講義</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}{c.code ? ` (${c.code})` : ''}
                </option>
              ))}
            </select>
            <input
              type="text"
              placeholder="🔍 搜尋高亮概念節點..."
              value={searchKeyword}
              onChange={(e) => setSearchKeyword(e.target.value)}
              style={{
                padding: '0.38rem 0.7rem',
                borderRadius: '8px',
                border: '1px solid var(--border-color)',
                backgroundColor: 'var(--bg-input)',
                color: 'var(--text-main)',
                fontSize: '0.82rem',
                width: '190px',
              }}
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="secondary"
              onClick={() => setZoom((z) => Math.min(2.4, Number((z + 0.15).toFixed(2))))}
              style={{ padding: '0.32rem 0.55rem', fontSize: '0.8rem' }}
              title="放大"
            >
              ＋
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => setZoom((z) => Math.max(0.45, Number((z - 0.15).toFixed(2))))}
              style={{ padding: '0.32rem 0.55rem', fontSize: '0.8rem' }}
              title="縮小"
            >
              －
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}
              style={{ padding: '0.32rem 0.6rem', fontSize: '0.78rem' }}
            >
              重置視角
            </button>
            <button
              type="button"
              className="primary"
              onClick={handleBuildGraph}
              disabled={building}
              style={{ padding: '0.4rem 0.85rem', fontSize: '0.82rem', fontWeight: 600 }}
            >
              {building ? '✨ AI 萃取概念網絡中...' : '✨ AI 生成／更新知識圖譜'}
            </button>
          </div>
        </div>

        {/* 圖例與錯誤提示 */}
        <div style={{
          padding: '0.4rem 1rem',
          backgroundColor: 'var(--surface-muted)',
          borderBottom: '1px solid var(--border-color)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.75rem',
          fontSize: '0.75rem',
          color: 'var(--text-muted)',
          flexWrap: 'wrap',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
            <span>🖱️ 拖曳節點調整位置 · 拖曳空白處平移 · 滾輪縮放</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
              <span style={{ width: '10px', height: '10px', borderRadius: '50%', border: '2px solid #f59e0b', display: 'inline-block' }} />
              金橘光暈＝歷屆考點概念
            </span>
          </div>
          {updatedAt && (
            <span>
              最後更新：{new Date(updatedAt).toLocaleString('zh-TW', { hour12: false })}（{nodes.length} 節點 / {edges.length} 關聯）
            </span>
          )}
        </div>

        {error && (
          <div style={{
            margin: '0.75rem 1rem 0',
            padding: '0.6rem 0.85rem',
            borderRadius: '8px',
            backgroundColor: 'var(--danger-bg)',
            border: '1px solid var(--danger)',
            color: 'var(--danger)',
            fontSize: '0.82rem',
          }}>
            {error}
          </div>
        )}

        {/* SVG 互動式畫布 */}
        <div
          style={{ flex: 1, position: 'relative', overflow: 'hidden', cursor: 'grab', userSelect: 'none' }}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={handlePointerUp}
          onWheel={handleWheel}
        >
          {loading ? (
            <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
              正在載入知識圖譜...
            </div>
          ) : nodes.length === 0 ? (
            <div style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '2rem',
              textAlign: 'center',
              color: 'var(--text-muted)',
              gap: '0.75rem',
            }}>
              <div style={{ fontSize: '2.5rem' }}>🕸️</div>
              <div style={{ fontSize: '1rem', fontWeight: 600, color: 'var(--text-main)' }}>
                尚未建立此範圍的知識關聯圖譜
              </div>
              <div style={{ fontSize: '0.85rem', maxWidth: '460px', lineHeight: 1.5 }}>
                點擊右上角「✨ AI 生成／更新知識圖譜」，系統將跨講義自動萃取核心概念節點、前置邏輯關係與歷屆考點光暈，幫助您一眼掌握知識網絡。
              </div>
              <button
                type="button"
                className="primary"
                onClick={handleBuildGraph}
                disabled={building}
                style={{ marginTop: '0.25rem' }}
              >
                {building ? '✨ AI 萃取中...' : '✨ 立即生成知識圖譜'}
              </button>
            </div>
          ) : (
            <svg
              ref={svgRef}
              width="100%"
              height="100%"
              viewBox="0 0 900 560"
              onPointerDown={handleCanvasPointerDown}
              style={{ display: 'block', width: '100%', height: '100%' }}
            >
              <defs>
                <marker
                  id="graph-arrow"
                  viewBox="0 0 10 10"
                  refX="10"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--text-muted)" />
                </marker>
              </defs>

              <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
                {/* 關聯邊 (Edges) */}
                {edges.map((edge, idx) => {
                  const s = positions[edge.source];
                  const t = positions[edge.target];
                  if (!s || !t) return null;
                  const midX = (s.x + t.x) / 2;
                  const midY = (s.y + t.y) / 2;
                  const isHighlighted = selectedNode && (edge.source === selectedNode.id || edge.target === selectedNode.id);
                  return (
                    <g key={`${edge.source}-${edge.target}-${idx}`} opacity={matchedNodeIds && !isHighlighted ? 0.35 : 0.9}>
                      <line
                        x1={s.x}
                        y1={s.y}
                        x2={t.x}
                        y2={t.y}
                        stroke={isHighlighted ? 'var(--primary)' : 'var(--border-color)'}
                        strokeWidth={isHighlighted ? 2.4 : 1.5}
                        markerEnd="url(#graph-arrow)"
                      />
                      {edge.relation && (
                        <g transform={`translate(${midX}, ${midY})`}>
                          <rect
                            x={-28}
                            y={-9}
                            width={56}
                            height={18}
                            rx={4}
                            fill="var(--surface-color)"
                            stroke="var(--border-color)"
                            strokeWidth={0.8}
                          />
                          <text
                            textAnchor="middle"
                            dominantBaseline="central"
                            fontSize="9.5"
                            fill="var(--text-muted)"
                          >
                            {edge.relation}
                          </text>
                        </g>
                      )}
                    </g>
                  );
                })}

                {/* 概念節點 (Nodes) */}
                {nodes.map((node) => {
                  const p = positions[node.id] || { x: 450, y: 280 };
                  const importance = Math.min(5, Math.max(1, Number(node.importance) || 3));
                  const r = 16 + importance * 4.5;
                  const fillColor = categoryColorMap[node.category || '一般講義'] || '#2563eb';
                  const isExamHot = Number(node.examHitCount || 0) > 0;
                  const isSelected = selectedNode?.id === node.id;
                  const dimmed = matchedNodeIds && !matchedNodeIds.has(node.id);

                  return (
                    <g
                      key={node.id}
                      data-graph-node="true"
                      transform={`translate(${p.x}, ${p.y})`}
                      onPointerDown={(e) => handleNodePointerDown(e, node)}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedNode(node);
                      }}
                      style={{ cursor: 'pointer', opacity: dimmed ? 0.25 : 1 }}
                    >
                      {isExamHot && (
                        <circle
                          r={r + 7}
                          fill="none"
                          stroke="#f59e0b"
                          strokeWidth={3}
                          strokeDasharray="4 2"
                          opacity={0.9}
                        />
                      )}
                      {isSelected && (
                        <circle
                          r={r + 11}
                          fill="none"
                          stroke="var(--primary)"
                          strokeWidth={2.5}
                        />
                      )}
                      <circle
                        r={r}
                        fill={fillColor}
                        stroke="var(--surface-color)"
                        strokeWidth={2.5}
                      />
                      <text
                        y={0}
                        textAnchor="middle"
                        dominantBaseline="central"
                        fontSize={importance >= 4 ? '11.5' : '10.5'}
                        fontWeight="700"
                        fill="#ffffff"
                        style={{ pointerEvents: 'none' }}
                      >
                        {node.label.length > 8 ? `${node.label.slice(0, 7)}…` : node.label}
                      </text>
                      {isExamHot && (
                        <text
                          y={-r - 9}
                          textAnchor="middle"
                          fontSize="10"
                          fontWeight="700"
                          fill="#f59e0b"
                          style={{ pointerEvents: 'none' }}
                        >
                          🔥{node.examHitCount}
                        </text>
                      )}
                    </g>
                  );
                })}
              </g>
            </svg>
          )}

          {/* 浮動概念詳情資訊卡 */}
          {selectedNode && (
            <div style={{
              position: 'absolute',
              left: '1rem',
              bottom: '1rem',
              width: '320px',
              maxWidth: 'calc(100% - 2rem)',
              backgroundColor: 'var(--surface-color)',
              border: '1px solid var(--border-color)',
              borderRadius: '12px',
              padding: '0.9rem 1rem',
              boxShadow: 'var(--shadow-md)',
              zIndex: 20,
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
                <div>
                  <div style={{ fontSize: '0.95rem', fontWeight: 700, color: 'var(--text-main)' }}>
                    {selectedNode.label}
                  </div>
                  <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', marginTop: '0.15rem' }}>
                    {selectedNode.category} · 重要度 {'★'.repeat(Math.min(5, Math.max(1, selectedNode.importance || 3)))}
                  </div>
                </div>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setSelectedNode(null)}
                  style={{ padding: '0.15rem 0.45rem', fontSize: '0.75rem' }}
                >
                  ✕
                </button>
              </div>

              {Number(selectedNode.examHitCount || 0) > 0 && (
                <div style={{
                  marginTop: '0.45rem',
                  display: 'inline-block',
                  fontSize: '0.72rem',
                  fontWeight: 700,
                  padding: '0.15rem 0.5rem',
                  borderRadius: '9999px',
                  backgroundColor: 'var(--warning-bg)',
                  color: 'var(--warning)',
                  border: '1px solid var(--warning)',
                }}>
                  🔥 考古題命中 {selectedNode.examHitCount} 次
                </div>
              )}

              {selectedNode.summary && (
                <p style={{ fontSize: '0.8rem', lineHeight: 1.5, color: 'var(--text-main)', margin: '0.55rem 0' }}>
                  {selectedNode.summary}
                </p>
              )}

              {relatedLinks.length > 0 && (
                <div style={{ marginTop: '0.5rem' }}>
                  <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: '0.3rem' }}>
                    關聯概念
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem' }}>
                    {relatedLinks.slice(0, 6).map((link, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => setSelectedNode(link.node)}
                        style={{
                          fontSize: '0.71rem',
                          padding: '0.18rem 0.45rem',
                          borderRadius: '6px',
                          backgroundColor: 'var(--surface-muted)',
                          color: 'var(--text-main)',
                          border: '1px solid var(--border-color)',
                          cursor: 'pointer',
                        }}
                      >
                        {link.direction} {link.relation}：{link.node.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {selectedNode.sourceDocId && (
                <button
                  type="button"
                  className="primary"
                  onClick={() => setPreviewState({
                    documentId: selectedNode.sourceDocId,
                    filename: selectedNode.sourceDocTitle || '講義原文',
                    pageNumber: selectedNode.pageNumber,
                    snippet: selectedNode.summary,
                    courseId: selectedCourseId !== 'all' ? selectedCourseId : null,
                  })}
                  style={{ width: '100%', marginTop: '0.7rem', fontSize: '0.8rem', padding: '0.45rem 0.7rem' }}
                >
                  📖 開啟原始講義頁碼{selectedNode.pageNumber ? `（第 ${selectedNode.pageNumber} 頁）` : ''}
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 點擊「開啟原始講義頁碼」時展開右側抽屜 */}
      <RightPreviewDrawer
        previewState={previewState}
        onClose={() => setPreviewState(null)}
      />
    </div>
  );
}
