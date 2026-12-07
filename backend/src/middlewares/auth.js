import { errorResponse } from '../utils/response.js';
import { verifyJwt } from '../utils/jwt.js';

/**
 * 身分驗證中介層 (Authentication Middleware)
 * 同時支援：
 * 1. Authorization: Bearer <JWT> 標頭驗證
 * 2. GET 檔案預覽 / 下載查詢參數 ?token=<JWT>
 * 3. Express Session Cookie (lecture_sid)
 * 成功時將使用者身分綁定於 req.user，嚴格禁止下游路由依賴客戶端傳入之 user_id。
 */
export function requireAuth(req, res, next) {
  const authHeader = req.headers?.authorization;
  let bearerToken = null;

  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    bearerToken = authHeader.slice(7).trim();
  } else if (req.method === 'GET' && typeof req.query?.token === 'string' && req.query.token.trim()) {
    bearerToken = req.query.token.trim();
  }

  if (bearerToken) {
    try {
      const payload = verifyJwt(bearerToken);
      if (!payload || !payload.sub) {
        return errorResponse(res, 'UNAUTHORIZED', '無效的存取憑證', 401);
      }
      req.user = {
        id: payload.sub,
        email: payload.email,
        displayName: payload.displayName,
      };
      return next();
    } catch {
      return errorResponse(
        res,
        'UNAUTHORIZED',
        '登入憑證已過期或無效，請重新登入',
        401
      );
    }
  }

  if (!req.session || !req.session.userId) {
    return errorResponse(
      res,
      'UNAUTHORIZED',
      '請先登入後再進行此操作',
      401
    );
  }

  // 將經由伺服器端簽署認證之使用者資訊注入 req.user
  req.user = {
    id: req.session.userId,
    email: req.session.userEmail,
    displayName: req.session.userDisplayName,
  };

  next();
}
