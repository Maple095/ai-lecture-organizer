import { jest } from '@jest/globals';
import { setOcrRecognizer, cleanOcrText } from '../src/services/ocrService.js';
import { ImageParser, PdfParser, getParserForFile } from '../src/parsers/index.js';

describe('Module 3: OCR & Multi-format Parsing', () => {
  afterEach(() => {
    setOcrRecognizer(null);
    jest.restoreAllMocks();
  });

  test('cleanOcrText removes spaces between Chinese characters and collapses blank lines', () => {
    expect(cleanOcrText('微 積 分  基 本 定 理\n\n\n\nLimit  test')).toBe('微積分  基本定理\n\nLimit  test'.replace('微積分  基本定理', '微積分基本定理'));
    expect(cleanOcrText(null)).toBe('');
  });

  test('getParserForFile resolves ImageParser for png/jpg/jpeg', () => {
    expect(getParserForFile('.png', 'image/png')).toBeInstanceOf(ImageParser);
    expect(getParserForFile('.jpg')).toBeInstanceOf(ImageParser);
    expect(getParserForFile('jpeg')).toBeInstanceOf(ImageParser);
  });

  test('ImageParser returns OCR section with page 1 and metadata', async () => {
    setOcrRecognizer(async () => ({ text: '第 三 章 數 列 與 級 數', confidence: 88.6 }));
    const result = await new ImageParser().parse(Buffer.from('fake-image'));
    expect(result.fullText).toBe('第三章數列與級數');
    expect(result.sections).toHaveLength(1);
    expect(result.sections[0].sourceLocation).toMatchObject({ type: 'image', pageNumber: 1, ocr: true });
    expect(result.metadata).toMatchObject({ pageCount: 1, ocrUsed: true, ocrConfidence: 89 });
  });

  test('ImageParser throws OCR_NO_TEXT when nothing recognized', async () => {
    setOcrRecognizer(async () => ({ text: '   ', confidence: 5 }));
    await expect(new ImageParser().parse(Buffer.from('x'))).rejects.toMatchObject({ code: 'OCR_NO_TEXT' });
  });

  test('PdfParser.ocrPages OCRs each page screenshot and reports progress', async () => {
    const parser = new PdfParser();
    const calls = [];
    setOcrRecognizer(async (buf) => ({ text: `頁面內容 ${buf.toString()}`, confidence: 90 }));

    // 以 mock 取代 PDFParse，避免需要真實掃描檔
    const { createRequire } = await import('module');
    const req = createRequire(import.meta.url);
    const raw = req('pdf-parse');
    const original = raw.PDFParse;
    raw.PDFParse = class {
      async getScreenshot() {
        return {
          total: 2,
          pages: [
            { pageNumber: 1, data: new Uint8Array(Buffer.from('A')) },
            { pageNumber: 2, data: new Uint8Array(Buffer.from('B')) },
          ],
        };
      }
      async destroy() {}
    };

    try {
      const res = await parser.ocrPages(Buffer.from('pdf'), { onProgress: (p) => calls.push(p) });
      expect(res.pageCount).toBe(2);
      expect(res.sections).toHaveLength(2);
      expect(res.sections[1].sourceLocation).toMatchObject({ type: 'pdf', pageNumber: 2, ocr: true });
      expect(res.sections[0].text).toBe('頁面內容 A');
      expect(calls).toEqual([
        { current: 1, total: 2, stage: 'ocr' },
        { current: 2, total: 2, stage: 'ocr' },
      ]);
    } finally {
      raw.PDFParse = original;
    }
  });
});
