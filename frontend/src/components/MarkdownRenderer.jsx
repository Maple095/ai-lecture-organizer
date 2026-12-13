import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeRaw from 'rehype-raw';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';

const LATEX_BRACE_COMMANDS = [
  'binom', 'frac', 'dfrac', 'tfrac', 'cfrac',
  'sqrt', 'mathbb', 'mathbf', 'mathrm', 'mathcal', 'text',
  'overline', 'underline', 'hat', 'bar', 'vec',
];

const LATEX_SYMBOL_COMMANDS = [
  'sum', 'prod', 'int', 'lim', 'infty',
  'cdot', 'times', 'div', 'pm', 'mp',
  'leq', 'geq', 'neq', 'approx', 'equiv',
  'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'theta', 'lambda', 'mu', 'sigma', 'pi', 'omega',
];

export function parseTimestampToSeconds(ts) {
  if (!ts || typeof ts !== 'string') return 0;
  const parts = ts.trim().split(':').map((n) => parseInt(n, 10));
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function normalizeMathInner(inner) {
  let s = inner;
  // 將程式語言不等號與比較符號正規化為標準 LaTeX
  s = s.replace(/\/=|!=/g, '\\neq ');
  s = s.replace(/<=/g, '\\leq ');
  s = s.replace(/>=/g, '\\geq ');
  s = s.replace(/~=|≈/g, '\\approx ');

  // 在公式區塊內部補回遺失反斜線的常見 LaTeX 指令
  const braceCmdRe = new RegExp(`(?<!\\\\)\\b(${LATEX_BRACE_COMMANDS.join('|')})\\s*\\{`, 'g');
  s = s.replace(braceCmdRe, '\\$1{');

  const symCmdRe = new RegExp(`(?<!\\\\)\\b(${LATEX_SYMBOL_COMMANDS.join('|')})\\b`, 'g');
  s = s.replace(symCmdRe, '\\$1');

  return s;
}

function normalizePlainTextSegment(text) {
  let out = text;

  // 1. 保險機制：對於公式外圍偶爾漏包 $ 的不等號算式（如 N /= 2000 或 a != b），轉為行內 LaTeX
  out = out.replace(
    /([A-Za-z0-9_)\]}])\s*(?:\/=|!=)\s*([A-Za-z0-9_(\[{])/g,
    '$$$1 \\neq $2$$'
  );

  // 2. 補回段落中裸露（未包裹 $）的帶大括號指令 (例如 binom{n}{k} -> \binom{n}{k}、frac{a}{b} -> \frac{a}{b})
  const bracePattern = new RegExp(`(?<!\\\\)\\b(${LATEX_BRACE_COMMANDS.join('|')})\\s*\\{`, 'g');
  out = out.replace(bracePattern, '\\$1{');

  // 3. 統一全形【來源 N】與【N】為半形 [來源 N]，並移除外層冗長括號（如「（見【來源 1】與【來源 2】）」）
  out = out.replace(/【\s*(?:來源\s*)?(\d+)\s*】/g, '[來源 $1]');
  out = out.replace(
    /[（(]\s*(?:見|參考|詳見|如)?\s*((?:\[(?:來源\s*)?\d+\](?:\s*[與和及、,]\s*)?)+)\s*[)）]/g,
    (_full, innerGroup) => {
      const nums = Array.from(innerGroup.matchAll(/\[(?:來源\s*)?(\d+)\]/g)).map((m) => `[來源 ${m[1]}]`);
      return nums.length > 0 ? ` ${nums.join(' ')}` : _full;
    }
  );

  // 4. 將時間戳記 [03:25] 或 [1:02:10] 轉為可點擊藍色時間膠囊連結
  out = out.replace(/\[((?:\d{1,2}:)?\d{1,2}:\d{2})\](?!\()/g, (_, ts) => {
    const secs = parseTimestampToSeconds(ts);
    return `[▶ ${ts}](#ts-${secs})`;
  });

  return out;
}

function repairLatexSegment(segment) {
  let out = segment;

  // 1. 將 \[ ... \] 轉為區塊公式 $$ ... $$，將 \( ... \) 轉為行內公式 $ ... $
  out = out.replace(/\\\[([\s\S]*?)\\\]/g, (_, inner) => `\n$$\n${inner.trim()}\n$$\n`);
  out = out.replace(/\\\(([\s\S]*?)\\\)/g, (_, inner) => `$${inner.trim()}$`);

  // 2. 使用單一聯合正則同時匹配 $$ ... $$ 區塊公式與 $ ... $ 行內公式，避免拆壞雙錢字號
  const mathParts = out.split(/(\$\$[\s\S]+?\$\$|\$[^$\n]+?\$)/g);
  return mathParts
    .map((part, idx) => {
      if (idx % 2 === 1) {
        if (part.startsWith('$$') && part.endsWith('$$')) {
          return `$$${normalizeMathInner(part.slice(2, -2))}$$`;
        }
        return `$${normalizeMathInner(part.slice(1, -1))}$`;
      }
      return normalizePlainTextSegment(part);
    })
    .join('');
}

/**
 * Markdown 與數學公式前處理：
 * - 保護 fenced code block (```...```) 與行內代碼 (`...`) 不被誤改
 * - 轉換 \[...\] / \(...\) 為 $$...$$ / $...$
 * - 修復遺失反斜線的 \binom、\frac 等指令
 */
export function preprocessMarkdownMath(content) {
  if (!content || typeof content !== 'string') return '';

  const parts = content.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return parts
    .map((part, idx) => (idx % 2 === 1 ? part : repairLatexSegment(part)))
    .join('');
}

function transformChildrenWithCitations(children, handleCitationPress, sources, printMode = false, occurrence = null) {
  if (typeof children === 'string') {
    const parts = children.split(/(\[(?:來源\s*)?\d+\])/g);
    if (parts.length === 1) return children;
    return parts.map((part, idx) => {
      const m = part.match(/^\[(?:來源\s*)?(\d+)\]$/);
      if (!m) return part;
      const num = Number(m[1]);
      if (printMode) {
        return (
          <sup key={`cite-${num}-${idx}`} className="pdf-citation-sup">
            [{num}]
          </sup>
        );
      }
      const matchedSource = Array.isArray(sources)
        ? (sources.find((s) => Number(s.citationIndex) === num) || sources[num - 1] || null)
        : null;
      // 同一段落裡同一個來源可能出現多次，記下這是第幾次，才能找出被點的是哪一句
      let nth = 0;
      if (occurrence) {
        nth = occurrence[num] || 0;
        occurrence[num] = nth + 1;
      }
      return (
        <button
          key={`cite-${num}-${idx}`}
          type="button"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            handleCitationPress(num, matchedSource, nth);
          }}
          className="inline-flex items-center px-2 py-0.5 mx-0.5 rounded-full text-xs font-medium bg-indigo-500/20 text-indigo-300 border border-indigo-400/40 hover:bg-indigo-500/40 hover:text-white cursor-pointer transition select-none"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            fontWeight: 700,
            fontSize: '0.72rem',
            color: 'var(--primary)',
            backgroundColor: 'var(--primary-light)',
            border: '1px solid var(--primary-border)',
            borderRadius: '9999px',
            padding: '0.05rem 0.45rem',
            margin: '0 0.18rem',
            verticalAlign: 'baseline',
            cursor: 'pointer',
          }}
          title={matchedSource
            ? `點擊查看來源 ${num}：${matchedSource.filename || matchedSource.title || ''}${matchedSource.pageNumber ? ` (第 ${matchedSource.pageNumber} 頁)` : ''}`
            : `點擊查看來源 ${num} 原文`}
        >
          來源 {num}
        </button>
      );
    });
  }

  if (Array.isArray(children)) {
    return children.map((child, idx) => (
      <React.Fragment key={idx}>
        {transformChildrenWithCitations(child, handleCitationPress, sources, printMode, occurrence)}
      </React.Fragment>
    ));
  }

  if (React.isValidElement(children)) {
    const tagName = children.type;
    if (tagName === 'code' || tagName === 'pre' || tagName === 'button' || tagName === 'a' || tagName === 'sup') {
      return children;
    }
    if (children.props && children.props.children !== undefined) {
      return React.cloneElement(children, {
        ...children.props,
        children: transformChildrenWithCitations(children.props.children, handleCitationPress, sources, printMode, occurrence),
      });
    }
  }

  return children;
}

/** 取出 React children 的純文字（包含尚未轉換的 [來源 N] 標記） */
function flattenText(children) {
  if (children === null || children === undefined || typeof children === 'boolean') return '';
  if (typeof children === 'string' || typeof children === 'number') return String(children);
  if (Array.isArray(children)) return children.map(flattenText).join('');
  if (React.isValidElement(children)) return flattenText(children.props?.children);
  return '';
}

export default function MarkdownRenderer({
  content,
  sources = [],
  onCitationClick,
  onTimestampClick,
  inline = false,
  printMode = false,
}) {
  if (!content) return null;

  const processed = preprocessMarkdownMath(content);

  function handleCitationPress(num, matchedSource = null, contextText = '', nth = 0) {
    const resolved = matchedSource || (Array.isArray(sources)
      ? (sources.find((s) => Number(s.citationIndex) === num) || sources[num - 1] || null)
      : null);
    if (onCitationClick) {
      // contextText：引用標記所在段落的文字，供預覽面板找出 AI 實際引用的那一句
      onCitationClick(num, sources, resolved, contextText, nth);
    }
  }

  const wrapWithCitations = (Tag) => ({ children, node: _node, ...props }) => {
    const contextText = flattenText(children);
    return (
      <Tag {...props}>
        {transformChildrenWithCitations(
          children,
          (num, matched, nth) => handleCitationPress(num, matched, contextText, nth),
          sources,
          printMode,
          {}
        )}
      </Tag>
    );
  };

  const Wrapper = inline ? 'span' : 'div';
  const ParagraphTag = inline ? 'span' : 'p';

  return (
    <Wrapper className={inline ? 'markdown-body markdown-inline' : 'markdown-body'}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeRaw, [rehypeKatex, { strict: false, throwOnError: false }]]}
        components={{
          p: wrapWithCitations(ParagraphTag),
          li: wrapWithCitations('li'),
          td: wrapWithCitations('td'),
          th: wrapWithCitations('th'),
          blockquote: wrapWithCitations('blockquote'),
          strong: wrapWithCitations('strong'),
          em: wrapWithCitations('em'),
          h1: wrapWithCitations('h1'),
          h2: wrapWithCitations('h2'),
          h3: wrapWithCitations('h3'),
          h4: wrapWithCitations('h4'),
          h5: wrapWithCitations('h5'),
          h6: wrapWithCitations('h6'),
          a({ href, children, ...props }) {
            if (href && href.startsWith('#ts-')) {
              const seconds = parseInt(href.replace('#ts-', ''), 10) || 0;
              return (
                <button
                  type="button"
                  onClick={() => onTimestampClick && onTimestampClick(seconds)}
                  title={`跳轉至影片 ${String(children).replace('▶ ', '')} 播放`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.2rem',
                    fontWeight: 700,
                    fontSize: '0.74rem',
                    color: '#ffffff',
                    backgroundColor: '#0284c7',
                    border: '1px solid #0369a1',
                    borderRadius: '9999px',
                    padding: '0.08rem 0.55rem',
                    margin: '0 0.2rem',
                    verticalAlign: 'baseline',
                    cursor: 'pointer',
                  }}
                >
                  {children}
                </button>
              );
            }
            return (
              <a href={href} target="_blank" rel="noopener noreferrer" {...props}>
                {children}
              </a>
            );
          },
          table({ children }) {
            return (
              <div className="markdown-table-wrap">
                <table>{children}</table>
              </div>
            );
          },
        }}
      >
        {processed}
      </ReactMarkdown>
    </Wrapper>
  );
}
