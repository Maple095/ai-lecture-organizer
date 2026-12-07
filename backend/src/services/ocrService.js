/**
 * OCR 服務 (tesseract.js, 語言: 繁體中文 + 英文)
 * - 延遲載入 tesseract.js，避免未使用 OCR 時拖慢啟動或測試
 * - 可注入 recognizer (供單元測試以 mock 取代真實 OCR)
 */
export const OCR_LANGUAGES = 'chi_tra+eng';
export const MIN_TEXT_CHARS_FOR_NON_SCANNED = 50;

let customRecognizer = null;
let workerPromise = null;

/**
 * 注入自訂 recognizer（測試用）。傳入 null 還原預設。
 * recognizer: async (imageBuffer) => ({ text, confidence })
 */
export function setOcrRecognizer(fn) {
  customRecognizer = fn;
}

async function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { createWorker } = await import('tesseract.js');
      return createWorker(OCR_LANGUAGES);
    })().catch((err) => {
      workerPromise = null;
      throw err;
    });
  }
  return workerPromise;
}

export async function terminateOcrWorker() {
  if (!workerPromise) return;
  try {
    const worker = await workerPromise;
    await worker.terminate();
  } catch {
    // ignore
  }
  workerPromise = null;
}

/**
 * 清理 OCR 文字：移除中文字之間 OCR 常見的多餘空白與控制字元
 */
export function cleanOcrText(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/([\u4e00-\u9fff])[ \t]+(?=[\u4e00-\u9fff])/g, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 對單張圖片 Buffer 進行 OCR
 * @param {Buffer|Uint8Array} imageBuffer
 * @returns {Promise<{ text: string, confidence: number }>}
 */
export async function recognizeImage(imageBuffer) {
  if (customRecognizer) {
    const r = await customRecognizer(imageBuffer);
    return { text: cleanOcrText(r?.text), confidence: r?.confidence ?? 0 };
  }
  try {
    const worker = await getWorker();
    const { data } = await worker.recognize(Buffer.from(imageBuffer));
    return { text: cleanOcrText(data?.text), confidence: data?.confidence ?? 0 };
  } catch (err) {
    const e = new Error(`OCR_FAILED: ${err.message}`);
    e.code = 'OCR_FAILED';
    throw e;
  }
}
