import mammoth from 'mammoth';
import { PptxParser } from '../parsers/pptxParser.js';

/** Office 格式瀏覽器無法原生預覽，改為伺服器端轉成 HTML 閱覽頁 */
export const HTML_PREVIEW_EXTENSIONS = ['.pptx', '.docx'];

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const PAGE_STYLE = `
  body{margin:0;background:#f1f5f9;font-family:-apple-system,"Segoe UI","Noto Sans TC","Microsoft JhengHei",sans-serif;color:#0f172a;line-height:1.7}
  header{position:sticky;top:0;background:#1e293b;color:#fff;padding:.75rem 1.25rem;font-size:.95rem;z-index:1}
  main{max-width:900px;margin:1.25rem auto;padding:0 1rem}
  .slide{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:1.25rem 1.5rem;margin-bottom:1rem;box-shadow:0 1px 3px rgba(0,0,0,.06)}
  .slide .no{font-size:.75rem;color:#64748b;margin-bottom:.35rem}
  .slide h2{font-size:1.15rem;margin:0 0 .6rem;color:#1d4ed8}
  .slide li{margin:.15rem 0}
  .doc{background:#fff;border-radius:10px;padding:1.5rem 2rem;box-shadow:0 1px 3px rgba(0,0,0,.06)}
  .doc table{border-collapse:collapse}.doc td,.doc th{border:1px solid #cbd5e1;padding:.3rem .6rem}
  .doc img{max-width:100%}
  .note{font-size:.8rem;color:#64748b;text-align:center;margin:1rem 0}
`;

function wrapPage(title, bodyHtml) {
  return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>${PAGE_STYLE}</style></head><body><header>${escapeHtml(title)}</header><main>${bodyHtml}</main></body></html>`;
}

export async function renderPptxPreviewHtml(buffer, filename) {
  const parsed = await new PptxParser().parse(buffer);
  const slides = parsed.sections.map((s) => {
    const loc = s.sourceLocation;
    const body = s.text.replace(/^【[^】]*】\n?/, '');
    const title = loc.slideTitle && body.startsWith(loc.slideTitle) ? loc.slideTitle : `投影片 ${loc.slideNumber}`;
    const rest = body.startsWith(loc.slideTitle) ? body.slice(loc.slideTitle.length).trim() : body;
    return `<section class="slide" id="slide-${loc.slideNumber}"><div class="no">投影片 ${loc.slideNumber} / ${parsed.metadata.slideCount}</div><h2>${escapeHtml(title)}</h2>${rest ? `<p>${escapeHtml(rest)}</p>` : ''}</section>`;
  });
  const content = slides.length
    ? slides.join('')
    : '<p class="note">此簡報沒有可擷取的文字內容（可能全為圖片）。</p>';
  return wrapPage(
    filename,
    `${content}<p class="note">純文字閱覽模式：僅顯示投影片文字，版面與圖片請下載原檔檢視。</p>`
  );
}

export async function renderDocxPreviewHtml(buffer, filename) {
  const result = await mammoth.convertToHtml({ buffer });
  return wrapPage(filename, `<article class="doc">${result.value || '<p>（文件無內容）</p>'}</article>`);
}

export async function renderHtmlPreview(ext, buffer, filename) {
  if (ext === '.pptx') return renderPptxPreviewHtml(buffer, filename);
  if (ext === '.docx') return renderDocxPreviewHtml(buffer, filename);
  throw new Error(`UNSUPPORTED_HTML_PREVIEW: ${ext}`);
}
