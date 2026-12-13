import { rateLimit } from 'express-rate-limit';
import { config } from '../config/index.js';

function buildLimiter({ windowMs, limit, code, message }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    // 測試環境不限流，避免影響自動化測試
    skip: () => config.env === 'test',
    handler: (req, res) => {
      res.status(429).json({
        success: false,
        error: { code, message },
      });
    },
  });
}

/** 登入 / 註冊：每個 IP 15 分鐘最多 20 次，防止暴力破解密碼 */
export const authLimiter = buildLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  code: 'TOO_MANY_AUTH_ATTEMPTS',
  message: '嘗試次數過多，請 15 分鐘後再試',
});

/** 忘記密碼 / 重設密碼：每個 IP 1 小時最多 5 次，防止濫發信件與猜測驗證碼 */
export const passwordResetLimiter = buildLimiter({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  code: 'TOO_MANY_RESET_REQUESTS',
  message: '密碼重設申請次數過多，請 1 小時後再試',
});

/** AI 相關功能：每個 IP 每分鐘最多 20 次，避免伺服器預設 AI 金鑰額度被灌爆 */
export const aiLimiter = buildLimiter({
  windowMs: 60 * 1000,
  limit: 20,
  code: 'TOO_MANY_AI_REQUESTS',
  message: 'AI 請求過於頻繁，請稍候一分鐘再試',
});

/** 公開分享連結：每個 IP 每分鐘最多 60 次，防止猜測 token 與大量下載 */
export const publicShareLimiter = buildLimiter({
  windowMs: 60 * 1000,
  limit: 60,
  code: 'TOO_MANY_REQUESTS',
  message: '請求過於頻繁，請稍候再試',
});
