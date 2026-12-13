import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';

const A4_WIDTH_PX = 794;
const A4_HEIGHT_PX = 1123;
const PAGE_MARGIN_Y_PX = 44;
const PAGE_CONTENT_HEIGHT_PX = A4_HEIGHT_PX - PAGE_MARGIN_Y_PX * 2; // 1035px

/**
 * DOM 元素邊界感知智慧分頁（Element-Aware Page Break）
 * 依序檢查所有不可分割的區塊與行級元素，若跨頁則以 marginTop 推擠至下一頁開頭
 */
function adjustPageBreaksBeforeCapture(containerEl) {
  const prevPaddingTop = containerEl.style.paddingTop;
  const prevPaddingBottom = containerEl.style.paddingBottom;

  // 暫時將容器上下內距歸零，由輸出階段每頁統一加上 44px 上下留白，確保推擠基準與裁切線完全對齊
  containerEl.style.paddingTop = '0px';
  containerEl.style.paddingBottom = '0px';

  const blocks = Array.from(
    containerEl.querySelectorAll('h1, h2, h3, h4, p, li, tr, .katex-display, blockquote, pre')
  );
  const modified = [];

  for (const el of blocks) {
    const containerRect = containerEl.getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    const top = rect.top - containerRect.top;
    const height = rect.height;
    if (height <= 0 || height > PAGE_CONTENT_HEIGHT_PX * 0.85) continue;

    const isHeading = /^H[1-4]$/.test(el.tagName);
    const effectiveBottom = isHeading ? top + height + 36 : top + height;
    const startPage = Math.floor(Math.max(0, top) / PAGE_CONTENT_HEIGHT_PX);
    const endPage = Math.floor(Math.max(0, effectiveBottom - 1) / PAGE_CONTENT_HEIGHT_PX);

    if (endPage > startPage) {
      const nextPageTop = (startPage + 1) * PAGE_CONTENT_HEIGHT_PX;
      const pushDown = Math.ceil(nextPageTop - top);
      if (pushDown > 0 && pushDown < PAGE_CONTENT_HEIGHT_PX) {
        const prevMarginTop = el.style.marginTop;
        const currentMarginTop = parseFloat(getComputedStyle(el).marginTop) || 0;
        el.style.marginTop = `${currentMarginTop + pushDown}px`;
        modified.push({ el, prevMarginTop });
      }
    }
  }

  return () => {
    containerEl.style.paddingTop = prevPaddingTop;
    containerEl.style.paddingBottom = prevPaddingBottom;
    for (const item of modified) {
      item.el.style.marginTop = item.prevMarginTop;
    }
  };
}

/**
 * 將渲染好繁體中文與 KaTeX 數學公式的 DOM 容器轉為多頁標準 A4 PDF Blob
 * @param {HTMLElement} containerEl
 * @param {string} filename
 * @returns {Promise<{ blob: Blob, pageCount: number, filename: string }>}
 */
export async function exportElementToPdfBlob(containerEl, filename = 'AI學習筆記.pdf') {
  if (!containerEl) {
    throw new Error('找不到可供匯出 PDF 的排版容器');
  }

  const restoreLayout = adjustPageBreaksBeforeCapture(containerEl);
  const captureScale = 2;
  let canvas;
  try {
    canvas = await html2canvas(containerEl, {
      scale: captureScale,
      useCORS: true,
      backgroundColor: '#ffffff',
      logging: false,
    });
  } finally {
    restoreLayout();
  }

  const pdf = new jsPDF({
    orientation: 'p',
    unit: 'mm',
    format: 'a4',
  });

  const pdfWidthMm = pdf.internal.pageSize.getWidth(); // 210mm
  const pdfHeightMm = pdf.internal.pageSize.getHeight(); // 297mm

  const scaleRatio = canvas.width / A4_WIDTH_PX;
  const bandHeightPx = Math.round(PAGE_CONTENT_HEIGHT_PX * scaleRatio);
  const marginYPx = Math.round(PAGE_MARGIN_Y_PX * scaleRatio);
  const fullPageHeightPx = Math.round(A4_HEIGHT_PX * scaleRatio);

  let yOffset = 0;
  let pageIndex = 0;

  while (yOffset < canvas.height) {
    const sliceHeight = Math.min(bandHeightPx, canvas.height - yOffset);
    if (sliceHeight <= 4) break;

    const pageCanvas = document.createElement('canvas');
    pageCanvas.width = canvas.width;
    pageCanvas.height = fullPageHeightPx;
    const ctx = pageCanvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
    ctx.drawImage(
      canvas,
      0,
      yOffset,
      canvas.width,
      sliceHeight,
      0,
      marginYPx,
      canvas.width,
      sliceHeight
    );

    const imgData = pageCanvas.toDataURL('image/png');
    if (pageIndex > 0) pdf.addPage();
    pdf.addImage(imgData, 'PNG', 0, 0, pdfWidthMm, pdfHeightMm, undefined, 'FAST');

    yOffset += bandHeightPx;
    pageIndex += 1;
  }

  const blob = pdf.output('blob');
  const pageCount = pdf.getNumberOfPages();
  const safeName = filename.toLowerCase().endsWith('.pdf') ? filename : `${filename}.pdf`;

  return {
    blob,
    pageCount,
    filename: safeName,
  };
}
