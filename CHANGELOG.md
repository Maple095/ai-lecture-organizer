# 修改日誌（Changelog）

本檔案記錄 AI 雲端講義整理與搜尋平台的所有程式修改，最新的修改放在最上面。
每次修改程式碼時都要同步更新這份日誌。

格式說明：
- **新增**：新功能或新檔案
- **修正**：錯誤或安全漏洞修正
- **變更**：既有行為的調整
- **部署注意**：上線前必須做的設定

---

## [2026-12-13] 安全性強化（P0）

### 修正
- **伺服器 AI 金鑰外洩 / SSRF**（`backend/src/services/aiService.js`、新增 `backend/src/utils/urlSafety.js`）
  - 使用伺服器預設金鑰時，一律送到伺服器設定的 `DEFAULT_AI_BASE_URL`，忽略前端傳入的 `baseUrl`。
  - 使用者自訂 `baseUrl` 必須是公開的 https 網址；localhost、私有 IP、內部主機名稱、含帳密的網址一律拒絕（回傳 400 `INVALID_AI_BASE_URL`）。
- **忘記密碼無法使用、日誌洩漏 token**（`backend/src/services/authService.js`、新增 `backend/src/services/mailService.js`）
  - 透過 Resend 寄出重設驗證碼信件。
  - 伺服器日誌不再記錄 Email 與明文 token。
  - 正式環境永遠不在 API 回應中回傳 token（移除 `EXPOSE_RESET_TOKEN` 開關）。
- **CORS 信任所有網站**（`backend/src/app.js`）
  - 改為只允許 `CORS_ORIGINS` 列出的網域；開發環境自動允許 `localhost:5173`。
- **預設簽章密鑰寫死在公開 repo**（`backend/src/config/index.js`、`backend/src/index.js`）
  - 正式環境若未設定 `SESSION_SECRET`、仍使用預設值或長度不足 32 字元，伺服器拒絕啟動。

### 新增
- **速率限制**（新增 `backend/src/middlewares/rateLimit.js`，套件 `express-rate-limit`）
  - 登入 / 註冊：每個 IP 15 分鐘 20 次。
  - 忘記密碼 / 重設密碼：每個 IP 1 小時 5 次。
  - AI 問答與分析（POST）：每個 IP 每分鐘 20 次。
- **安全性測試** `backend/tests/security.test.js`（7 項）。

### 變更
- `/api/health` 只回傳 `status`、`database`、`latencyMs`，不再公開環境名稱、uptime 與資料庫錯誤細節。
- `express.json` / `urlencoded` 請求大小上限由 20MB 降為 2MB（檔案上傳不受影響）。
- 前端忘記密碼提示文字移除「後端伺服器日誌」字樣（`frontend/src/components/AuthPanel.jsx`）。

### 部署注意
在 Render 的 Environment 設定以下變數後再部署：
| 變數 | 必填 | 說明 |
|---|---|---|
| `SESSION_SECRET` | 是 | 至少 32 字元的隨機字串，未設定伺服器會拒絕啟動 |
| `JWT_SECRET` | 否 | 未設定時沿用 `SESSION_SECRET` |
| `RESEND_API_KEY` | 建議 | Resend 的 API Key，未設定則收不到重設密碼信 |
| `MAIL_FROM` | 建議 | 寄件者，例如 `AI 講義知識庫 <noreply@你的網域>` |
| `CORS_ORIGINS` | 否 | 以逗號分隔的允許網域；前後端同網域時不需設定 |

### 測試
- 後端測試 137 項全數通過（原有 130 項 + 新增 7 項）。
