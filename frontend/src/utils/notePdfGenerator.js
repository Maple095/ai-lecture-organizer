import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';

/**
 * 在 html2canvas 截圖前微調跨頁邊界，避免 tr、h2、h3、blockquote 被硬生生切半
 */
function adjustPageBreaksBeforeCapture(containerEl) {
  const containerRect = containerEl.getBoundingClientRect();
  const cssPageHeight = (containerEl.offsetWidth * 297) / 210;
  if (!cssPageHeight || cssPageHeight <= 0) return () => {};

  const blocks = Array.from(
    containerEl.querySelectorAll('h1, h2, h3, tr, blockquote, pre')
  );
  const modified = [];

  for (const el of blocks) {
    const rect = el.getBoundingClientRect();
    const top = rect.top - containerRect.top;
    const height = rect.height;
    if (height <= 0 || height > cssPageHeight * 0.6) continue;

    const isHeading = /^H[1-3]$/.test(el.tagName);
    const effectiveBottom = isHeading ? top + height + 48 : top + height;
    const startPage = Math.floor(top / cssPageHeight);
    const endPage = Math.floor((effectiveBottom - 2) / cssPageHeight);

    if (endPage > startPage) {
      const nextPageTop = (startPage + 1) * cssPageHeight + 16;
      const pushDown = Math.max(0, Math.ceil(nextPageTop - top));
      if (pushDown > 0 && pushDown < cssPageHeight * 0.45) {
        const prevMarginTop = el.style.marginTop;
        el.style.marginTop = `${(parseFloat(getComputedStyle(el).marginTop) || 0) + pushDown}px`;
        modified.push({ el, prevMarginTop });
      }
    }
  }

  return () => {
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

  const restoreBreaks = adjustPageBreaksBeforeCapture(containerEl);
  let canvas;
  try {
    canvas = await html2canvas(containerEl, {
      scale: 2,
      useCORS: true,
      backgroundColor: '#ffffff',
      logging: false,
    });
  } finally {
    restoreBreaks();
  }

  const pdf = new jsPDF({
    orientation: 'p',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = pdf.internal.pageSize.getWidth(); // 210mm
  const pageHeight = pdf.internal.pageSize.getHeight(); // 297mm
  const pagePixelHeight = Math.floor((canvas.width * pageHeight) / pageWidth);

  let yOffset = 0;
  let pageIndex = 0;

  while (yOffset < canvas.height) {
    const sliceHeight = Math.min(pagePixelHeight, canvas.height - yOffset);
    if (sliceHeight <= 4) break;

    const pageCanvas = document.createElement('canvas');
    pageCanvas.width = canvas.width;
    pageCanvas.height = pagePixelHeight;
    const ctx = pageCanvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
    ctx.drawImage(canvas, 0, yOffset, canvas.width, sliceHeight, 0, 0, canvas.width, sliceHeight);

    const imgData = pageCanvas.toDataURL('image/png');
    if (pageIndex > 0) pdf.addPage();
    pdf.addImage(imgData, 'PNG', 0, 0, pageWidth, pageHeight, undefined, 'FAST');

    yOffset += sliceHeight;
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
