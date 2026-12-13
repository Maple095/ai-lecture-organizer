import React, { forwardRef, useMemo, useState } from 'react';

/**
 * 心智圖（純 SVG，不需額外套件）
 * - 中心主題在中間，第一層分支平均分到左右兩側
 * - 點節點左側的 ± 可展開／收合；點有 📎 的節點會開啟原文出處
 */

const BRANCH_COLORS = ['#2563eb', '#10b981', '#f59e0b', '#ef4444', '#7c3aed', '#06b6d4', '#db2777', '#65a30d'];
const ROW_HEIGHT = 40;
const COL_GAP = 48;
const FONT = '"Noto Sans TC", system-ui, -apple-system, sans-serif';

function textWidth(text, fontSize) {
  let w = 0;
  for (const ch of String(text)) {
    w += /[\u0000-ÿ]/.test(ch) ? fontSize * 0.58 : fontSize * 1.02;
  }
  return w;
}

function nodeSize(node, depth) {
  const fontSize = depth === 0 ? 17 : depth === 1 ? 14.5 : 13;
  const label = node.sources?.length ? `${node.label} 📎` : node.label;
  return { fontSize, width: Math.ceil(textWidth(label, fontSize) + (depth === 0 ? 36 : 24)), height: depth === 0 ? 44 : 30 };
}

/** 計算一側（左或右）的節點座標 */
function layoutSide(children, collapsed, direction, colorOffset) {
  const placed = [];
  const links = [];
  let cursorY = 0;
  const colWidths = [];

  // 先量每一層最寬的節點，決定欄位位置
  const measure = (node, depth) => {
    const { width } = nodeSize(node, depth);
    colWidths[depth] = Math.max(colWidths[depth] || 0, width);
    if (!collapsed.has(node.id)) node.children.forEach((c) => measure(c, depth + 1));
  };
  children.forEach((c) => measure(c, 1));

  const colX = (depth) => {
    let x = 0;
    for (let d = 1; d < depth; d += 1) x += colWidths[d] + COL_GAP;
    return x;
  };

  const place = (node, depth, color) => {
    const isOpen = !collapsed.has(node.id);
    const kids = isOpen ? node.children : [];
    let y;
    if (kids.length === 0) {
      y = cursorY + ROW_HEIGHT / 2;
      cursorY += ROW_HEIGHT;
    } else {
      const ys = kids.map((k) => place(k, depth + 1, color));
      y = (ys[0] + ys[ys.length - 1]) / 2;
    }
    const size = nodeSize(node, depth);
    const x = colX(depth);
    placed.push({ node, depth, color, x, y, ...size, direction, hasChildren: node.children.length > 0, isOpen });
    kids.forEach((k) => {
      const child = placed.find((p) => p.node === k);
      links.push({ from: { x: x + size.width, y }, to: { x: child.x, y: child.y }, color, depth: depth + 1 });
    });
    return y;
  };

  children.forEach((c, i) => place(c, 1, BRANCH_COLORS[(i + colorOffset) % BRANCH_COLORS.length]));
  return { placed, links, height: Math.max(cursorY, ROW_HEIGHT) };
}

function splitBranches(children) {
  const weight = (n) => Math.max(1, n.children.reduce((s, c) => s + weight(c), 0));
  const total = children.reduce((s, c) => s + weight(c), 0);
  const right = [];
  const left = [];
  let acc = 0;
  children.forEach((c) => {
    if (acc < total / 2 || children.length === 1) {
      right.push(c);
      acc += weight(c);
    } else {
      left.push(c);
    }
  });
  return { right, left };
}

const MindMapView = forwardRef(function MindMapView({ root, onNodeClick, fit = true }, svgRef) {
  const [collapsed, setCollapsed] = useState(() => new Set());

  const layout = useMemo(() => {
    const { right, left } = splitBranches(root.children);
    const R = layoutSide(right, collapsed, 1, 0);
    const L = layoutSide(left, collapsed, -1, right.length);
    const rootSize = nodeSize(root, 0);
    const height = Math.max(R.height, L.height, rootSize.height + 20) + 40;
    const sideWidth = (side) => side.placed.reduce((m, p) => Math.max(m, p.x + p.width), 0);
    const leftWidth = sideWidth(L);
    const rightWidth = sideWidth(R);
    const centerX = 20 + leftWidth + (leftWidth ? COL_GAP : 0) + rootSize.width / 2;
    const centerY = height / 2;
    const rootBox = { x: centerX - rootSize.width / 2, y: centerY - rootSize.height / 2, ...rootSize };

    const nodes = [];
    const links = [];
    const addSide = (side, dir) => {
      const offsetY = centerY - side.height / 2;
      const baseX = dir === 1 ? rootBox.x + rootBox.width + COL_GAP : rootBox.x - COL_GAP;
      const toAbs = (x, w) => (dir === 1 ? baseX + x : baseX - x - w);
      side.placed.forEach((p) => {
        nodes.push({ ...p, absX: toAbs(p.x, p.width), absY: offsetY + p.y });
        if (p.depth === 1) {
          const startX = dir === 1 ? rootBox.x + rootBox.width : rootBox.x;
          const endX = dir === 1 ? toAbs(p.x, p.width) : toAbs(p.x, p.width) + p.width;
          links.push({ x1: startX, y1: centerY, x2: endX, y2: offsetY + p.y, color: p.color, width: 3 });
        }
      });
      side.links.forEach((l) => {
        const x1 = dir === 1 ? baseX + l.from.x : baseX - l.from.x;
        const x2 = dir === 1 ? baseX + l.to.x : baseX - l.to.x;
        links.push({ x1, y1: offsetY + l.from.y, x2, y2: offsetY + l.to.y, color: l.color, width: l.depth <= 2 ? 2 : 1.4 });
      });
    };
    addSide(R, 1);
    addSide(L, -1);
    const width = centerX + rootSize.width / 2 + (rightWidth ? COL_GAP + rightWidth : 0) + 20;
    return { nodes, links, rootBox, width, height };
  }, [root, collapsed]);

  function toggle(id) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const { nodes, links, rootBox, width, height } = layout;

  return (
    <svg
      ref={svgRef}
      xmlns="http://www.w3.org/2000/svg"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`心智圖：${root.label}`}
      style={{ display: 'block', fontFamily: FONT, width: fit ? '100%' : width, height: 'auto', minWidth: fit ? Math.min(width, 640) : undefined }}
    >
      <rect x="0" y="0" width={width} height={height} fill="#ffffff" />
      {links.map((l, i) => {
        const mx = (l.x1 + l.x2) / 2;
        return (
          <path
            key={i}
            d={`M ${l.x1} ${l.y1} C ${mx} ${l.y1}, ${mx} ${l.y2}, ${l.x2} ${l.y2}`}
            fill="none"
            stroke={l.color}
            strokeWidth={l.width}
            strokeOpacity="0.75"
          />
        );
      })}

      <g>
        <rect x={rootBox.x} y={rootBox.y} width={rootBox.width} height={rootBox.height} rx="12" fill="#1e293b" />
        <text x={rootBox.x + rootBox.width / 2} y={rootBox.y + rootBox.height / 2} textAnchor="middle" dominantBaseline="central" fill="#ffffff" fontSize={rootBox.fontSize} fontWeight="700">
          {root.label}
        </text>
      </g>

      {nodes.map((p) => {
        const isBranch = p.depth === 1;
        const clickable = p.node.sources?.length > 0;
        const top = p.absY - p.height / 2;
        const toggleX = p.direction === 1 ? p.absX + p.width + 9 : p.absX - 9;
        return (
          <g key={p.node.id}>
            <g
              onClick={clickable ? () => onNodeClick?.(p.node) : undefined}
              style={{ cursor: clickable ? 'pointer' : 'default' }}
            >
              <title>{p.node.note ? `${p.node.label}：${p.node.note}` : p.node.label}{clickable ? '（點擊查看原文）' : ''}</title>
              <rect
                x={p.absX}
                y={top}
                width={p.width}
                height={p.height}
                rx="8"
                fill={isBranch ? p.color : '#ffffff'}
                stroke={p.color}
                strokeWidth={isBranch ? 0 : 1.4}
              />
              <text
                x={p.absX + p.width / 2}
                y={p.absY}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={p.fontSize}
                fontWeight={isBranch ? 700 : 500}
                fill={isBranch ? '#ffffff' : '#0f172a'}
              >
                {clickable ? `${p.node.label} 📎` : p.node.label}
              </text>
            </g>
            {p.hasChildren && (
              <g onClick={() => toggle(p.node.id)} style={{ cursor: 'pointer' }} data-export-hide="true">
                <title>{p.isOpen ? '收合' : '展開'}</title>
                <circle cx={toggleX} cy={p.absY} r="8" fill="#ffffff" stroke={p.color} strokeWidth="1.5" />
                <text x={toggleX} y={p.absY} textAnchor="middle" dominantBaseline="central" fontSize="12" fontWeight="700" fill={p.color}>
                  {p.isOpen ? '−' : '+'}
                </text>
              </g>
            )}
          </g>
        );
      })}
    </svg>
  );
});

export default MindMapView;
