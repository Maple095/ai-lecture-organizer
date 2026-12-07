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

function repairLatexSegment(segment) {
  let out = segment;

  // 1. 將 \[ ... \] 轉為區塊公式 $$ ... $$，將 \( ... \) 轉為行內公式 $ ... $
  out = out.replace(/\\\[([\s\S]*?)\\\]/g, (_, inner) => `\n$$\n${inner.trim()}\n$$\n`);
  out = out.replace(/\\\(([\s\S]*?)\\\)/g, (_, inner) => `$${inner.trim()}$`);

  // 2. 補回被跳脫吃掉反斜線的帶大括號指令 (例如 binom{n}{k} -> \binom{n}{k}、frac{a}{b} -> \frac{a}{b})
  const bracePattern = new RegExp(`(?<!\\\\)\\b(${LATEX_BRACE_COMMANDS.join('|')})\\s*\\{`, 'g');
  out = out.replace(bracePattern, '\\$1{');

  // 3. 補回常見無大括號運算符號/希臘字母 (例如 sum_{i=1}, leq, times)
  const symPattern = new RegExp(`(?<!\\\\)\\b(${LATEX_SYMBOL_COMMANDS.join('|')})(?=\\s*[_^{]|\\b)`, 'g');
  out = out.replace(symPattern, (match, cmd, offset, fullStr) => {
    // 只在前後看起來像數學語境（附近有 $、_、^、{、} 或前後為空白/運算符）時補反斜線，避免誤傷英文單字如 text 或 sum
    const prev = fullStr[offset - 1] || '';
    const next = fullStr[offset + match.length] || '';
    if (next === '_' || next === '^' || next === '{' || prev === '$' || next === '$') {
      return `\\${cmd}`;
    }
    return match;
  });

  // 4. 將獨立的引用標記 [來源 N] 或 [N] 轉成內部連結，以便在 ReactMarkdown 內渲染為可點擊膠囊
  out = out.replace(/\[(來源\s*)?(\d+)\](?!\()/g, (full, _prefix, num) => `[${full.slice(1, -1)}](#citation-${num})`);

  return out;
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

export default function MarkdownRenderer({ content, onCitationClick }) {
  if (!content) return null;

  const processed = preprocessMarkdownMath(content);

  return (
    <div className="markdown-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeRaw, [rehypeKatex, { strict: false, throwOnError: false }]]}
        components={{
          a({ href, children, ...props }) {
            if (href && href.startsWith('#citation-')) {
              const num = parseInt(href.replace('#citation-', ''), 10);
              return (
                <button
                  type="button"
                  onClick={() => onCitationClick && onCitationClick(num)}
                  title={onCitationClick ? `點擊查看來源 ${num} 原文` : undefined}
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
                    cursor: onCitationClick ? 'pointer' : 'default',
                  }}
                >
                  [{children}]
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
    </div>
  );
}
