import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { apiFetch } from '../utils/api';
import { readStoredAiSettings } from './AiSettingsModal';
import RightPreviewDrawer from './RightPreviewDrawer';

const VIEWBOX_W = 1000;
const VIEWBOX_H = 620;

const CATEGORY_PALETTE = [
  '#6366f1', // indigo
  '#8b5cf6', // violet
  '#10b981', // emerald
  '#06b6d4', // cyan
  '#ec4899', // pink
  '#3b82f6', // blue
];

function getCategoryColor(category, categoryIndexMap) {
  if (!categoryIndexMap.has(category)) {
    categoryIndexMap.set(category, categoryIndexMap.size);
  }
  const idx = categoryIndexMap.get(category);
  return CATEGORY_PALETTE[idx % CATEGORY_PALETTE.length];
}

function measureTextUnits(str) {
  let units = 0;
  for (const ch of String(str || '')) {
    units += /[\u4e00-\u9fa5\u3000-\u303f\uff00-\uffef]/.test(ch) ? 1.85 : 1;
  }
  return units;
}

/**
 * 將概念名稱智慧換行（最多 2 行，絕不截斷成 ...），並計算自適應卡片寬高
 */
function getNodeCardLayout(node) {
  const raw = String(node?.label || node?.id || '').trim();
  const importance = Math.min(5, Math.max(1, Number(node?.importance) || 3));
  const totalUnits = measureTextUnits(raw);

  let lines = [raw];
  if (totalUnits > 18) {
    if (raw.includes(' ')) {
      const words = raw.split(/\s+/);
      let line1 = '';
      let line2 = '';
      let onSecondLine = false;
      for (const w of words) {
        if (!onSecondLine && (!line1 || measureTextUnits(`${line1} ${w}`) <= totalUnits * 0.56)) {
          line1 = line1 ? `${line1} ${w}` : w;
        } else {
          onSecondLine = true;
          line2 = line2 ? `${line2} ${w}` : w;
        }
      }
      lines = line2 ? [line1, line2] : [line1];
    } else {
      const chars = Array.from(raw);
      const mid = Math.ceil(chars.length / 2);
      lines = [chars.slice(0, mid).join(''), chars.slice(mid).join('')];
    }
  }

  const maxUnits = Math.max(...lines.map(measureTextUnits), 8);
  const width = Math.round(Math.max(128, Math.min(250, maxUnits * 7.8 + 34 + (importance >= 4 ? 10 : 0))));
  const height = lines.length > 1 ? 56 : 42;
  return { lines, width, height };
}

/**
 * 緊湊型矩形防重疊力導向佈局：
 * - 縮短理想連線距離至 190~220px
 * - 減弱全域斥力並增強向心引力，避免無關節點群過度發散
 * - 依卡片實際寬高 + 28px 安全邊距進行矩形碰撞分離
 */
function computeInitialLayout(nodes, edges, cardSizes) {
  const pos = {};
  const n = nodes.length;
  if (n === 0) return pos;

  const width = 920;
  const height = 540;
  const cx = width / 2;
  const cy = height / 2;
  const ringRadius = Math.max(150, Math.min(260, 120 + n * 7));

  nodes.forEach((node, i) => {
    const angle = (2 * Math.PI * i) / n - Math.PI / 2;
    pos[node.id] = {
      x: cx + ringRadius * Math.cos(angle),
      y: cy + ringRadius * Math.sin(angle),
    };
  });

  const iterations = 110;
  const linkDistance = 200;
  const k = 145;

  for (let iter = 0; iter < iterations; iter++) {
    const disp = {};
    nodes.forEach((node) => {
      disp[node.id] = { x: 0, y: 0 };
    });

    // 1. 適度全域斥力 + 矩形卡片（實際寬高 + 28px 安全間距）碰撞分離
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const u = nodes[i].id;
        const v = nodes[j].id;
        let dx = pos[u].x - pos[v].x;
        let dy = pos[u].y - pos[v].y;
        const dist = Math.max(1, Math.hypot(dx, dy));

        // 溫和的全域排斥力
        const repForce = (k * k) / (dist * 2.2);
        disp[u].x += (dx / dist) * repForce;
        disp[u].y += (dy / dist) * repForce;
        disp[v].x -= (dx / dist) * repForce;
        disp[v].y -= (dy / dist) * repForce;

        // 矩形卡片防重疊檢測（卡片寬高 + 28px 安全間距）
        const sU = cardSizes[u] || { width: 165, height: 56 };
        const sV = cardSizes[v] || { width: 165, height: 56 };
        const reqW = (sU.width + sV.width) / 2 + 28;
        const reqH = (sU.height + sV.height) / 2 + 28;

        if (Math.abs(dx) < reqW && Math.abs(dy) < reqH) {
          const overlapX = reqW - Math.abs(dx);
          const overlapY = reqH - Math.abs(dy);
          if (overlapX < overlapY) {
            const sign = dx >= 0 ? 1 : -1;
            disp[u].x += sign * overlapX * 0.55;
            disp[v].x -= sign * overlapX * 0.55;
          } else {
            const sign = dy >= 0 ? 1 : -1;
            disp[u].y += sign * overlapY * 0.55;
            disp[v].y -= sign * overlapY * 0.55;
          }
        }
      }
    }

    // 2. 連線彈簧吸引力（理想距離 190~220px）
    for (const edge of edges) {
      if (!pos[edge.source] || !pos[edge.target]) continue;
      const dx = pos[edge.source].x - pos[edge.target].x;
      const dy = pos[edge.source].y - pos[edge.target].y;
      const dist = Math.max(1, Math.hypot(dx, dy));
      const force = (dist - linkDistance) * 0.22;
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      disp[edge.source].x -= fx;
      disp[edge.source].y -= fy;
      disp[edge.target].x += fx;
      disp[edge.target].y += fy;
    }

    // 3. 向心引力，將無直接相連節點群適度拉向畫布中心
    const step = Math.max(3, 28 * (1 - iter / iterations));
    nodes.forEach((node) => {
      const id = node.id;
      disp[id].x += (cx - pos[id].x) * 0.085;
      disp[id].y += (cy - pos[id].y) * 0.085;
      const d = Math.max(1, Math.hypot(disp[id].x, disp[id].y));
      pos[id].x += (disp[id].x / d) * Math.min(d, step);
      pos[id].y += (disp[id].y / d) * Math.min(d, step);
    });
  }

  return pos;
}

/**
 * 計算節點邊界框並自動置中縮放至可視視窗中央（上方與左右留 60px，下方留 100px 避開 HUD）
 */
function computeFitView(nodes, pos, cardSizes) {
  if (!nodes || nodes.length === 0) {
    return { zoom: 1, pan: { x: 0, y: 0 } };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const node of nodes) {
    const p = pos[node.id];
    if (!p) continue;
    const size = cardSizes[node.id] || { width: 165, height: 56 };
    minX = Math.min(minX, p.x - size.width / 2);
    maxX = Math.max(maxX, p.x + size.width / 2);
    minY = Math.min(minY, p.y - size.height / 2);
    maxY = Math.max(maxY, p.y + size.height / 2);
  }

  if (!Number.isFinite(minX)) {
    return { zoom: 1, pan: { x: 0, y: 0 } };
  }

  const padLeft = 60;
  const padRight = 60;
  const padTop = 60;
  const padBottom = 100;
  const availW = VIEWBOX_W - padLeft - padRight;
  const availH = VIEWBOX_H - padTop - padBottom;

  const boxW = Math.max(160, maxX - minX);
  const boxH = Math.max(120, maxY - minY);
  const fitZoom = Math.min(
    1.0,
    Math.max(0.45, Math.min(availW / boxW, availH / boxH))
  );
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const targetCenterX = padLeft + availW / 2;
  const targetCenterY = padTop + availH / 2;

  return {
    zoom: Number(fitZoom.toFixed(3)),
    pan: {
      x: targetCenterX - centerX * fitZoom,
      y: targetCenterY - centerY * fitZoom,
    },
  };
}

/**
 * 計算從控制點 C 連向目標矩形卡片邊緣的交點，使箭頭精準停在卡片邊框外側
 */
function getRectEdgeIntersection(fromPt, targetCenter, targetSize, pad = 5) {
  const dx = targetCenter.x - fromPt.x;
  const dy = targetCenter.y - fromPt.y;
  if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) {
    return targetCenter;
  }
  const hw = targetSize.width / 2 + pad;
  const hh = targetSize.height / 2 + pad;
  const tx = Math.abs(dx) > 0.001 ? hw / Math.abs(dx) : Infinity;
  const ty = Math.abs(dy) > 0.001 ? hh / Math.abs(dy) : Infinity;
  const t = Math.min(tx, ty, 1);
  return {
    x: targetCenter.x - dx * t,
    y: targetCenter.y - dy * t,
  };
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
  const [hoveredNodeId, setHoveredNodeId] = useState(null);
  const [previewState, setPreviewState] = useState(null);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const viewRef = useRef({ zoom: 1, pan: { x: 0, y: 0 } });
  const dragStateRef = useRef(null);
  const svgRef = useRef(null);
  const containerRef = useRef(null);

  useEffect(() => {
    viewRef.current = { zoom, pan };
  }, [zoom, pan]);

  const cardSizes = useMemo(() => {
    const map = {};
    nodes.forEach((node) => {
      map[node.id] = getNodeCardLayout(node);
    });
    return map;
  }, [nodes]);

  const applyAutoLayoutAndFit = useCallback((targetNodes, targetEdges) => {
    const sizes = {};
    targetNodes.forEach((node) => {
      sizes[node.id] = getNodeCardLayout(node);
    });
    const nextPos = computeInitialLayout(targetNodes, targetEdges, sizes);
    const fit = computeFitView(targetNodes, nextPos, sizes);
    setPositions(nextPos);
    setZoom(fit.zoom);
    setPan(fit.pan);
  }, []);

  const handleFitView = useCallback(() => {
    const fit = computeFitView(nodes, positions, cardSizes);
    setZoom(fit.zoom);
    setPan(fit.pan);
  }, [nodes, positions, cardSizes]);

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
      setSelectedNode(null);
      setHoveredNodeId(null);
      applyAutoLayoutAndFit(fetchedNodes, fetchedEdges);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [applyAutoLayoutAndFit]);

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
      setSelectedNode(null);
      setHoveredNodeId(null);
      applyAutoLayoutAndFit(builtNodes, builtEdges);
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

  const activeFocusId = hoveredNodeId || selectedNode?.id || null;
  const focusedNeighborIds = useMemo(() => {
    if (!activeFocusId) return null;
    const set = new Set([activeFocusId]);
    edges.forEach((e) => {
      if (e.source === activeFocusId) set.add(e.target);
      if (e.target === activeFocusId) set.add(e.source);
    });
    return set;
  }, [activeFocusId, edges]);

  // 檢查雙向邊以錯開貝茲曲線弧度
  const edgePairSet = useMemo(() => {
    const set = new Set();
    edges.forEach((e) => set.add(`${e.source}__${e.target}`));
    return set;
  }, [edges]);

  function handleCanvasPointerDown(e) {
    if (e.target.closest('[data-graph-node="true"]')) return;
    dragStateRef.current = {
      type: 'pan',
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
      moved: false,
    };
  }

  function handleNodePointerDown(e, node) {
    e.stopPropagation();
    const pos = positions[node.id] || { x: 500, y: 310 };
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

  // 以原生 non-passive 事件攔截滾輪，避免縮放圖譜時連帶捲動外層瀏覽器視窗
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const handleWheel = (e) => {
      e.preventDefault();
      e.stopPropagation();

      const { zoom: prevZoom, pan: prevPan } = viewRef.current;
      const factor = e.deltaY < 0 ? 1.1 : 0.9;
      const nextZoom = Math.min(2.4, Math.max(0.35, Number((prevZoom * factor).toFixed(3))));
      if (nextZoom === prevZoom) return;

      const rect = el.getBoundingClientRect();
      const svgX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * VIEWBOX_W;
      const svgY = ((e.clientY - rect.top) / Math.max(1, rect.height)) * VIEWBOX_H;
      const scaleRatio = nextZoom / prevZoom;
      const nextPan = {
        x: svgX - (svgX - prevPan.x) * scaleRatio,
        y: svgY - (svgY - prevPan.y) * scaleRatio,
      };

      viewRef.current = { zoom: nextZoom, pan: nextPan };
      setZoom(nextZoom);
      setPan(nextPan);
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, []);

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
                width: '200px',
              }}
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            {updatedAt && (
              <span style={{ fontSize: '0.73rem', color: 'var(--text-muted)' }}>
                {nodes.length} 節點 · {edges.length} 關聯
              </span>
            )}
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
          ref={containerRef}
          style={{
            flex: 1,
            position: 'relative',
            overflow: 'hidden',
            cursor: 'grab',
            userSelect: 'none',
            touchAction: 'none',
            overscrollBehavior: 'contain',
          }}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={handlePointerUp}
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
              viewBox={`0 0 ${VIEWBOX_W} ${VIEWBOX_H}`}
              onPointerDown={handleCanvasPointerDown}
              onClick={() => setSelectedNode(null)}
              style={{ display: 'block', width: '100%', height: '100%' }}
            >
              <defs>
                <marker
                  id="graph-arrow-normal"
                  viewBox="0 0 10 10"
                  refX="9"
                  refY="5"
                  markerWidth="6.5"
                  markerHeight="6.5"
                  orient="auto"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--text-muted)" />
                </marker>
                <marker
                  id="graph-arrow-active"
                  viewBox="0 0 10 10"
                  refX="9"
                  refY="5"
                  markerWidth="7"
                  markerHeight="7"
                  orient="auto"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--primary)" />
                </marker>
                <filter id="hot-node-glow" x="-20%" y="-20%" width="140%" height="140%">
                  <feDropShadow dx="0" dy="0" stdDeviation="4" floodColor="#f43f5e" floodOpacity="0.45" />
                </filter>
              </defs>

              <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
                {/* 貝茲曲線關聯邊與方向箭頭 */}
                {edges.map((edge, idx) => {
                  const s = positions[edge.source];
                  const t = positions[edge.target];
                  if (!s || !t) return null;

                  const dx = t.x - s.x;
                  const dy = t.y - s.y;
                  const dist = Math.max(1, Math.hypot(dx, dy));
                  const nx = -dy / dist;
                  const ny = dx / dist;

                  const hasReverse = edgePairSet.has(`${edge.target}__${edge.source}`);
                  const curveOffset = hasReverse ? 38 : 20;
                  const ctrlX = (s.x + t.x) / 2 + nx * curveOffset;
                  const ctrlY = (s.y + t.y) / 2 + ny * curveOffset;

                  const targetSize = cardSizes[edge.target] || { width: 150, height: 48 };
                  const endPt = getRectEdgeIntersection({ x: ctrlX, y: ctrlY }, t, targetSize, 4);

                  const pathD = `M ${s.x} ${s.y} Q ${ctrlX} ${ctrlY} ${endPt.x} ${endPt.y}`;
                  const labelX = 0.25 * s.x + 0.5 * ctrlX + 0.25 * endPt.x;
                  const labelY = 0.25 * s.y + 0.5 * ctrlY + 0.25 * endPt.y;

                  const isFocusConnected = activeFocusId
                    ? (edge.source === activeFocusId || edge.target === activeFocusId)
                    : false;
                  const isSearchDimmed = matchedNodeIds && (!matchedNodeIds.has(edge.source) && !matchedNodeIds.has(edge.target));
                  const isFocusDimmed = activeFocusId && !isFocusConnected;
                  const opacity = (isSearchDimmed || isFocusDimmed) ? 0.18 : 0.92;

                  const labelText = edge.relation || '';
                  const pillW = Math.max(46, measureTextUnits(labelText) * 6.5 + 16);

                  return (
                    <g key={`${edge.source}-${edge.target}-${idx}`} opacity={opacity} style={{ transition: 'opacity 0.18s ease' }}>
                      <path
                        d={pathD}
                        fill="none"
                        stroke={isFocusConnected ? 'var(--primary)' : 'var(--text-muted)'}
                        strokeOpacity={isFocusConnected ? 0.95 : 0.55}
                        strokeWidth={isFocusConnected ? 2.4 : 1.5}
                        markerEnd={isFocusConnected ? 'url(#graph-arrow-active)' : 'url(#graph-arrow-normal)'}
                      />
                      {labelText && (
                        <g transform={`translate(${labelX}, ${labelY})`}>
                          <rect
                            x={-pillW / 2}
                            y={-9}
                            width={pillW}
                            height={18}
                            rx={5}
                            fill="var(--surface-color)"
                            fillOpacity={0.94}
                            stroke={isFocusConnected ? 'var(--primary-border)' : 'var(--border-color)'}
                            strokeWidth={0.9}
                          />
                          <text
                            textAnchor="middle"
                            dominantBaseline="central"
                            fontSize="9.5"
                            fontWeight={isFocusConnected ? '700' : '500'}
                            fill={isFocusConnected ? 'var(--primary)' : 'var(--text-muted)'}
                          >
                            {labelText}
                          </text>
                        </g>
                      )}
                    </g>
                  );
                })}

                {/* 自適應圓角卡片節點 */}
                {nodes.map((node) => {
                  const p = positions[node.id] || { x: 500, y: 310 };
                  const layout = cardSizes[node.id] || { lines: [node.label], width: 150, height: 48 };
                  const { lines, width: cardW, height: cardH } = layout;

                  const catColor = categoryColorMap[node.category || '一般講義'] || '#6366f1';
                  const hits = Number(node.examHitCount || 0);
                  const isHighExam = hits >= 3;
                  const isMedExam = hits >= 1 && hits < 3;
                  const isSelected = selectedNode?.id === node.id;

                  const isDimmedBySearch = matchedNodeIds && !matchedNodeIds.has(node.id);
                  const isDimmedByFocus = focusedNeighborIds && !focusedNeighborIds.has(node.id);
                  const opacity = (isDimmedBySearch || isDimmedByFocus) ? 0.22 : 1;

                  const borderColor = isSelected
                    ? 'var(--primary)'
                    : isHighExam
                      ? '#f43f5e'
                      : isMedExam
                        ? '#f59e0b'
                        : catColor;

                  const strokeW = isSelected ? 2.8 : (isHighExam || isMedExam ? 2.2 : 1.6);

                  return (
                    <g
                      key={node.id}
                      data-graph-node="true"
                      transform={`translate(${p.x}, ${p.y})`}
                      onPointerDown={(e) => handleNodePointerDown(e, node)}
                      onMouseEnter={() => setHoveredNodeId(node.id)}
                      onMouseLeave={() => setHoveredNodeId((prev) => (prev === node.id ? null : prev))}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedNode(node);
                      }}
                      filter={isHighExam ? 'url(#hot-node-glow)' : undefined}
                      style={{ cursor: 'pointer', opacity, transition: 'opacity 0.18s ease' }}
                    >
                      {/* 卡片主體 */}
                      <rect
                        x={-cardW / 2}
                        y={-cardH / 2}
                        width={cardW}
                        height={cardH}
                        rx={14}
                        ry={14}
                        fill="var(--surface-color)"
                        stroke={borderColor}
                        strokeWidth={strokeW}
                      />
                      {/* 左側分類色條 */}
                      <rect
                        x={-cardW / 2 + 5}
                        y={-cardH / 2 + 8}
                        width={4}
                        height={cardH - 16}
                        rx={2}
                        fill={catColor}
                      />
                      {/* 完整概念文字（支援最多 2 行換行，不截斷） */}
                      {lines.length === 1 ? (
                        <text
                          x={4}
                          y={0}
                          textAnchor="middle"
                          dominantBaseline="central"
                          fontSize="12"
                          fontWeight="700"
                          fill="var(--text-main)"
                          style={{ pointerEvents: 'none' }}
                        >
                          {lines[0]}
                        </text>
                      ) : (
                        <>
                          <text
                            x={4}
                            y={-8}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fontSize="11.5"
                            fontWeight="700"
                            fill="var(--text-main)"
                            style={{ pointerEvents: 'none' }}
                          >
                            {lines[0]}
                          </text>
                          <text
                            x={4}
                            y={9}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fontSize="11.5"
                            fontWeight="700"
                            fill="var(--text-main)"
                            style={{ pointerEvents: 'none' }}
                          >
                            {lines[1]}
                          </text>
                        </>
                      )}

                      {/* 右上角考題命中數實心小膠囊徽章 */}
                      {hits > 0 && (
                        <g transform={`translate(${cardW / 2 - 12}, ${-cardH / 2})`}>
                          <rect
                            x={-18}
                            y={-10}
                            width={36}
                            height={20}
                            rx={10}
                            fill={isHighExam ? '#f43f5e' : '#f59e0b'}
                          />
                          <text
                            textAnchor="middle"
                            dominantBaseline="central"
                            fontSize="10"
                            fontWeight="800"
                            fill="#ffffff"
                            style={{ pointerEvents: 'none' }}
                          >
                            🔥{hits}
                          </text>
                        </g>
                      )}
                    </g>
                  );
                })}
              </g>
            </svg>
          )}

          {/* 右下角半透明懸浮控制列 (HUD) 與圖例 */}
          {nodes.length > 0 && (
            <div
              className="right-4 bottom-4"
              style={{
                position: 'absolute',
                right: '16px',
                bottom: '16px',
                maxWidth: 'calc(100% - 32px)',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-end',
                gap: '0.45rem',
                zIndex: 15,
              }}
            >
              <div style={{
                display: 'inline-flex',
                flexWrap: 'wrap',
                justifyContent: 'flex-end',
                alignItems: 'center',
                gap: '0.35rem',
                padding: '0.4rem 0.55rem',
                borderRadius: '10px',
                backgroundColor: 'var(--surface-color)',
                border: '1px solid var(--border-color)',
                boxShadow: 'var(--shadow-sm)',
                opacity: 0.94,
              }}>
                <button
                  type="button"
                  className="secondary"
                  onClick={handleFitView}
                  style={{ fontSize: '0.75rem', padding: '0.26rem 0.55rem' }}
                  title="置中並縮放至全覽畫面"
                >
                  🎯 置中全覽
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => applyAutoLayoutAndFit(nodes, edges)}
                  style={{ fontSize: '0.75rem', padding: '0.26rem 0.55rem' }}
                  title="重新計算防重疊排版"
                >
                  🔄 重新整理排版
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setZoom((z) => Math.max(0.35, Number((z - 0.15).toFixed(3))))}
                  style={{ fontSize: '0.78rem', padding: '0.26rem 0.5rem' }}
                  title="縮小"
                >
                  －
                </button>
                <span style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-muted)', minWidth: '40px', textAlign: 'center' }}>
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setZoom((z) => Math.min(2.4, Number((z + 0.15).toFixed(3))))}
                  style={{ fontSize: '0.78rem', padding: '0.26rem 0.5rem' }}
                  title="放大"
                >
                  ＋
                </button>
              </div>

              <div style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.75rem',
                padding: '0.32rem 0.7rem',
                borderRadius: '8px',
                backgroundColor: 'var(--surface-color)',
                border: '1px solid var(--border-color)',
                fontSize: '0.71rem',
                color: 'var(--text-muted)',
                opacity: 0.92,
              }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                  <span style={{ width: '10px', height: '10px', borderRadius: '3px', border: '2px solid #f43f5e', display: 'inline-block' }} />
                  高頻考點 (≥3)
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                  <span style={{ width: '10px', height: '10px', borderRadius: '3px', border: '2px solid #f59e0b', display: 'inline-block' }} />
                  歷屆考點 (1~2)
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                  <span style={{ width: '10px', height: '10px', borderRadius: '3px', border: '2px solid #6366f1', display: 'inline-block' }} />
                  一般概念
                </span>
                <span>→ 前置/關聯方向</span>
              </div>
            </div>
          )}

          {/* 左下角浮動概念詳情資訊卡 */}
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
