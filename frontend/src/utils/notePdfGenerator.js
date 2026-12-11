import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';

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

  const canvas = await html2canvas(containerEl, {
    scale: 2,
    useCORS: true,
    backgroundColor: '#ffffff',
    logging: false,
  });

  const pdf = new jsPDF({
    orientation: 'p',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = pdf.internal.pageSize.getWidth(); // 210mm
  const pageHeight = pdf.internal.pageSize.getHeight(); // 297mm
  const imgData = canvas.toDataURL('image/png');
  const imgWidth = pageWidth;
  const imgHeight = (canvas.height * imgWidth) / canvas.width;

  let heightLeft = imgHeight;
  let position = 0;

  pdf.addImage(imgData, 'PNG', 0, position, imgWidth, imgHeight, undefined, 'FAST');
  heightLeft -= pageHeight;

  while (heightLeft > 2) {
    position = heightLeft - imgHeight;
    pdf.addPage();
    pdf.addImage(imgData, 'PNG', 0, position, imgWidth, imgHeight, undefined, 'FAST');
    heightLeft -= pageHeight;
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
