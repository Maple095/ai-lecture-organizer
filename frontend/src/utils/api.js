const TOKEN_STORAGE_KEY = 'lecture_jwt_token';

export function getAuthToken() {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function setAuthToken(token) {
  try {
    if (token) {
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // 忽略儲存空間限制異常
  }
}

/**
 * 統一封裝 Fetch API，自動夾帶 JWT Bearer Token 與 Cookie 憑證
 */
export async function apiFetch(url, options = {}) {
  const token = getAuthToken();
  const headers = new Headers(options.headers || {});

  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  return fetch(url, {
    ...options,
    headers,
    credentials: 'include',
  });
}

/**
 * 安全解析 Fetch 回應：先讀取純文字再解析 JSON，避免空回應或非 JSON 錯誤頁導致 Unexpected end of JSON input
 */
export async function safeParseJsonResponse(res) {
  const rawText = await res.text();
  let data = {};
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      throw new Error(`伺服器回傳非 JSON 格式 (HTTP ${res.status})`);
    }
  }
  if (!res.ok) {
    const errMsg =
      (typeof data.error === 'string' ? data.error : data.error?.message) ||
      data.message ||
      `請求失敗 (HTTP ${res.status})`;
    throw new Error(errMsg);
  }
  return data;
}

/**
 * 產生包含授權憑證的檔案預覽或下載 URL
 */
export function getDocumentActionUrl(documentId, action = 'preview', hash = '') {
  const token = getAuthToken();
  const base = `/api/documents/${documentId}/${action}`;
  const urlWithToken = token ? `${base}?token=${encodeURIComponent(token)}` : base;
  return hash ? `${urlWithToken}${hash}` : urlWithToken;
}

/**
 * 判斷講義是否為支援線上播放與時間戳記跳轉的本機影片／音訊檔案
 */
export function isVideoDocument(doc) {
  if (!doc) return false;
  const ext = (doc.file_extension || '').toLowerCase();
  const mime = (doc.mime_type || '').toLowerCase();
  return (
    ext === '.mp4' ||
    ext === '.webm' ||
    ext === '.mp3' ||
    ext === '.m4a' ||
    mime.startsWith('video/') ||
    mime.startsWith('audio/')
  );
}
