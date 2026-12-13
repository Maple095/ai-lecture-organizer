import { storageAdapter } from '../storage/index.js';
import { getDocumentBinary } from './documentService.js';

/**
 * 檔案傳送共用邏輯（登入者的講義路由與公開分享路由共用）
 */

export function fileExpiredError() {
  const err = new Error('此舊檔案已失效，請重新上傳');
  err.code = 'FILE_EXPIRED';
  err.status = 404;
  return err;
}

/**
 * 雙層檔案讀取：優先讀取儲存層（本機磁碟或 S3/R2）串流，若不存在則回退查詢 PostgreSQL BYTEA
 */
export async function resolveFileForResponse(doc, userId) {
  const opened = await storageAdapter.openStream(doc.storage_path);
  if (opened) {
    return { stream: opened.stream, buffer: null, fileSize: opened.size };
  }
  const bin = await getDocumentBinary({ id: doc.id, userId });
  if (bin.fileData) {
    return {
      stream: null,
      buffer: bin.fileData,
      mimeType: bin.mimeType || doc.mime_type,
      fileSize: bin.fileSize ?? bin.fileData.length,
    };
  }
  throw fileExpiredError();
}

/** 讀取整個檔案到記憶體（Office 轉 HTML 預覽用），同樣有 BYTEA 備援 */
export async function loadFileBuffer(doc, userId) {
  const buffer = await storageAdapter.readFile(doc.storage_path);
  if (buffer) return buffer;
  const bin = await getDocumentBinary({ id: doc.id, userId });
  if (bin.fileData) return bin.fileData;
  throw fileExpiredError();
}

/**
 * 物件儲存模式下，直接把瀏覽器導向短效簽章網址：
 * 檔案流量不經過 Render 伺服器，影片也能用 S3 原生的 Range 請求快轉。
 */
export async function redirectToSignedUrl(res, doc, disposition) {
  if (storageAdapter.kind !== 's3' || !doc.storage_path) return false;
  if (!(await storageAdapter.exists(doc.storage_path))) return false;
  const url = await storageAdapter.getSignedUrl(doc.storage_path, {
    filename: doc.original_filename,
    disposition,
    mimeType: doc.mime_type,
  });
  res.setHeader('Cache-Control', 'no-store');
  res.redirect(302, url);
  return true;
}

export function isMediaDoc(doc) {
  const mime = (doc.mime_type || '').toLowerCase();
  return mime.startsWith('video/') || mime.startsWith('audio/');
}
