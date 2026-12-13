# 修改日誌（Changelog）

本檔案記錄 AI 雲端講義整理與搜尋平台的所有程式修改，最新的修改放在最上面。
每次修改程式碼時都要同步更新這份日誌。

格式說明：
- **新增**：新功能或新檔案
- **修正**：錯誤或安全漏洞修正
- **變更**：既有行為的調整
- **部署注意**：上線前必須做的設定

---

## [2026-12-13] 期末 Demo 三大功能：心智圖與表格、引用精確標亮、A4 考前大抄

### 新增
- **一鍵生成心智圖與表格**（讀書工具面板「🧠 一鍵生成心智圖與表格」）
  - 後端新增 `POST /api/chat/study-map`（`aiService.generateStudyMap`），AI 依講義內容回傳心智圖樹狀結構與 1～4 張比較表，並驗證格式（最多 4 層、每層最多 8 個分支、引用編號必須真的存在）。
  - 前端新增 `MindMapView.jsx`（純 SVG、左右展開、可收合分支、符合寬度／實際大小切換）與 `StudyMapPanel.jsx`（心智圖／表格分頁、下載 PNG、存成筆記）。
  - 心智圖節點有 📎 的可以直接點，打開對應講義原文。
  - 計入 AI 使用量配額（功能名稱 `study_map`）。
- **點引用來源會跳到原文並標出確切引用的句子**
  - 新增 `frontend/src/utils/citationEvidence.js`：找出 AI 回答中引用那一句，再到原文逐句比對（中文二字詞＋英文單字），挑出最吻合的 1～2 句。
  - 預覽抽屜新增「📌 引用資訊」卡：顯示來源編號、頁碼、吻合度、AI 的說法、原文依據。
  - PDF 上確切依據的行用橘色框標出，並自動捲到那裡；文字檔則用橘色標亮。
  - 同一段裡有兩個 `[來源 1]` 時，分別對到各自那一句。
  - 掃描版 PDF（沒有文字層）或找不到吻合句子時，會明確說明，不會亂標。
  - 後端引用資料多帶來源片段原文（最多 2000 字），讓前端可以比對。
- **A4 考前大抄**
  - 下載 PDF 固定為一張 A4；內容稍微超過時會等比例縮小放進一頁（最多縮到約 80%），太多才分頁（`exportElementToSingleA4Pdf`）。
  - 工具列新增頁數提示：「剛好一張 A4」／「約 1.x 頁，下載時自動縮成一張」／「約 N 頁，建議一鍵濃縮」。
  - 點卡片上的講義頁碼時，預覽抽屜會用同樣的方式標出這張卡片根據的原文句子。

### 修正
- **所有數學公式的分數、上下標都變成跟正文一樣大**：KaTeX 的樣式表（0.19）和實際產生公式的版本（rehype-katex 內建 0.16）不一致，縮小字級的樣式沒套用。已將 `katex` 鎖在 `^0.16.47`，與 rehype-katex 一致。
- A4 大抄卡片內文被全域 `.markdown-body` 放大到 14.4px，排不密；現在沿用卡片字級。
- A4 大抄卡片標題被出處標籤擠成好幾行（例如「Kuber／netes」）；標籤空間不夠時改為換到下一行。
- A4 大抄只有一頁內容卻輸出成兩頁（來源索引被擠到第 2 頁）。
- 下載後太早釋放網址，部分瀏覽器會把檔名變成 `download`。

### 測試
- 新增 `backend/tests/studyMap.test.js`（5 項）與 `backend/tests/citationEvidence.test.js`（5 項）。
- 以 Playwright 實際操作驗證：心智圖產生與點節點開原文、PDF 引用橘框（吻合度 51%／87%）、A4 大抄雙欄／三欄、下載 PDF 為單頁 A4（210 × 297 mm）。

---

## [2026-12-13] 期末 Demo 範例帳號

### 新增
- **`npm run seed:demo`**（新增 `backend/src/scripts/seedDemo.js`）：一鍵建立 Demo 用的範例帳號與示範資料。
  - 帳號預設 `demo@lecture-demo.local`（`DEMO_EMAIL` 可改），密碼由 `DEMO_PASSWORD` 提供；沒提供就隨機產生並印在畫面上。密碼不寫進公開的 repo。
  - 示範資料：2 門課（雲端運算、資料庫系統）、4 份已解析完成的講義（可直接搜尋與 AI 問答）、5 張到期的間隔複習卡、1 個 30 天有效的課程分享連結。
  - 可重複執行：每次都重設密碼並重建這個帳號的示範資料，Demo 前跑一次就回到乾淨狀態；只會動到範例帳號自己的資料。

### 部署注意
- Render 免費方案沒有 Shell，可以在自己電腦的 `backend` 目錄執行，連到 Render 資料庫的 **External Database URL**：
  `DATABASE_URL='<External Database URL>' PGSSL=true DEMO_PASSWORD='<密碼>' APP_URL='https://<你的網址>' npm run seed:demo`
- 示範講義是小型文字檔，會同時存進 PostgreSQL（BYTEA），所以從自己電腦執行也能在 Render 上正常預覽與下載。

---

## [2026-12-13] 進階功能 3：使用量儀表板與配額、課程唯讀分享

### 新增
- **使用量儀表板**（新增 `backend/src/services/usageService.js`、`backend/src/routes/usage.js`、資料表 `ai_usage_events`；前端 `UsagePanel.jsx`）
  - 「講義管理與檢索」頁上方顯示：儲存空間用量條、今日 AI 額度、近 30 天每日 AI 使用長條圖、各功能使用次數。
  - 新 API `GET /api/usage`。
- **配額**（新增 `backend/src/middlewares/aiQuota.js`）
  - 使用**伺服器預設 AI 金鑰**時，每人每天最多 `AI_DAILY_QUOTA` 次（預設 50，台灣時間 00:00 重置），超過回 429 `AI_QUOTA_EXCEEDED`；自帶 API Key 不受限。失敗的 AI 呼叫不計入。
  - 每人講義總容量上限 `STORAGE_QUOTA_MB`（預設 500MB），超過回 413 `STORAGE_QUOTA_EXCEEDED`。
  - 統計查詢失敗時不擋使用者（可用性優先）。
- **課程唯讀分享連結**（新增 `backend/src/services/shareService.js`、`backend/src/routes/shares.js`、資料表 `course_shares`；前端 `ShareCourseModal.jsx`、`SharedCoursePage.jsx`）
  - 課程旁的 🔗 按鈕可建立分享連結，設定有效期限（1 / 7 / 30 天或永久）與是否允許下載原檔，可隨時撤銷，並顯示瀏覽次數。
  - 拿到連結的人不用登入，開啟 `/share/<token>` 即可閱讀講義文字內容、開啟或下載原檔（唯讀，不能使用 AI 或修改）。
  - 安全設計：token 為 32 bytes 隨機值，資料庫只存 SHA-256；無效、過期、撤銷一律回 404；每個 IP 每分鐘 60 次限流；回應加上 `noindex`、`no-store`、`no-referrer`；只有 PDF、圖片、影音可在瀏覽器內開啟，其他格式強制下載；筆記本底圖與其他課程的講義不會外流。
  - API：`POST/GET /api/courses/:courseId/shares`、`DELETE /api/courses/:courseId/shares/:shareId`、`GET /api/public/shares/:token`、`GET /api/public/shares/:token/documents/:docId/chunks`、`GET /api/public/shares/:token/documents/:docId/file`。
- **測試**：`backend/tests/usage-shares.test.js`（11 項）。另用 Playwright 實際操作過註冊、上傳、使用量面板、建立分享連結、未登入開啟分享頁、間隔複習，畫面與功能正常、沒有前端錯誤。

### 變更
- 檔案傳送邏輯（本機 / S3 / BYTEA 備援、簽章網址）抽成共用模組 `backend/src/services/fileDelivery.js`，講義路由與分享路由共用。
- `render.yaml` 加入 `EMBEDDING_API_KEY`、`AI_DAILY_QUOTA`、`STORAGE_QUOTA_MB`。

### 部署注意
| 變數 | 必填 | 說明 |
|---|---|---|
| `AI_DAILY_QUOTA` | 否 | 伺服器 AI 金鑰每人每日次數，預設 50，設 0 不限 |
| `STORAGE_QUOTA_MB` | 否 | 每人講義總容量，預設 500，設 0 不限 |

- 資料表 `ai_usage_events`、`course_shares` 會在啟動時自動建立。

### 測試
- 後端測試 183 項全數通過（原有 172 項 + 新增 11 項）；前端 `vite build` 成功。

---

## [2026-12-13] 進階功能 2：AI 學習（語意搜尋、間隔複習）

### 新增
- **pgvector 語意搜尋**（新增 `backend/src/services/embeddingService.js`、資料表 `chunk_embeddings`）
  - 講義解析完成後，背景佇列自動把每個文字切片轉成向量（OpenAI 相容 Embeddings API，預設 `text-embedding-3-small`、768 維），存進 PostgreSQL pgvector，並建立 HNSW 索引。
  - 用不同字眼也找得到意思相近的段落（例如搜「虛擬機」能找到寫「Hypervisor / VM」的段落）。
  - **混合搜尋**：全文檢索與語意搜尋用 Reciprocal Rank Fusion 合併排名；語意搜尋未啟用或 API 失敗時自動退回全文檢索。
  - `GET /api/search` 新增參數 `strategy=keyword|semantic|hybrid`（預設 keyword，原本呼叫方式不變）。
  - 新 API：`GET /api/search/semantic/status`（索引進度）、`POST /api/search/semantic/reindex`（為舊講義補建向量）。
  - AI 問答（RAG）檢索改用混合搜尋，回答更能找到相關段落。
  - 只使用伺服器設定的金鑰與端點，不接受前端傳入網址（沿用 P0 的防 SSRF 原則）。
  - 資料庫沒有 pgvector 時只會記錄警告，其他功能照常。
- **SM-2 間隔複習**（新增 `backend/src/services/srsService.js`、`backend/src/routes/reviews.js`、資料表 `review_cards`、`review_logs`）
  - 依 SuperMemo-2 演算法排程：答對間隔 1 天 → 6 天 → 上次間隔 × 難易係數；答錯從 1 天重來。
  - API：`POST /api/reviews/cards`（加入卡片，自動去重）、`GET /api/reviews/due`、`POST /api/reviews/cards/:id/review`（自評 0~5 分）、`GET /api/reviews/stats`（今日待複習、已熟記、近 30 天記得率）、`GET /api/reviews/cards`、`DELETE /api/reviews/cards/:id`。
- **前端**
  - 搜尋面板新增「混合 / 關鍵字 / 語意」切換，結果顯示語意相似度（`SearchPanel.jsx`）。
  - 新元件 `ReviewPanel.jsx`：今日待複習卡片、翻面、四段自評（忘了／困難／記得／很簡單）、下次複習時間。
  - 記憶卡新增「📅 加入間隔複習」按鈕；測驗答錯的題目自動排入間隔複習（`InteractiveFlashcard.jsx`、`InteractiveQuizCard.jsx`、新增 `utils/reviews.js`）。
- **測試**：`backend/tests/semantic.test.js`（8 項，含真實 pgvector 查詢與多租戶隔離）、`backend/tests/srs.test.js`（7 項）。

### 變更
- 背景佇列支援多種工作類型（`process_document`、`embed_document`）；向量工作失敗不會把講義狀態改回「待處理」。
- CI 的 PostgreSQL 映像改為 `pgvector/pgvector:pg16`（`.github/workflows/ci.yml`）。

### 部署注意
| 變數 | 必填 | 說明 |
|---|---|---|
| `EMBEDDING_API_KEY` | 啟用語意搜尋時 | 未設定時沿用 `DEFAULT_AI_API_KEY` |
| `EMBEDDING_BASE_URL` | 否 | 預設沿用 `DEFAULT_AI_BASE_URL`，再預設 OpenAI |
| `EMBEDDING_MODEL` | 否 | 預設 `text-embedding-3-small` |
| `EMBEDDING_DIMENSIONS` | 否 | 預設 768；**第一次建表後不要改**，改了要刪除 `chunk_embeddings` 重建 |
| `SEMANTIC_SEARCH` | 否 | 設 `off` 可關閉語意搜尋 |

- Render PostgreSQL 支援 pgvector，啟動時會自動執行 `CREATE EXTENSION vector`。
- 已上傳的舊講義要在登入後呼叫一次 `POST /api/search/semantic/reindex` 補建向量。
- 若伺服器金鑰是 Groq（沒有 Embeddings API），請另外設定 `EMBEDDING_API_KEY` / `EMBEDDING_BASE_URL` 指向 OpenAI，否則語意搜尋維持關閉、自動使用全文檢索。

### 測試
- 後端測試 172 項全數通過（原有 157 項 + 新增 15 項）；前端 `vite build` 成功。

---

## [2026-12-13] 進階功能 1：雲端架構（物件儲存、背景佇列、一鍵部署）

### 新增
- **S3 相容物件儲存**（新增 `backend/src/storage/s3Adapter.js`，套件 `@aws-sdk/client-s3`、`@aws-sdk/s3-request-presigner`）
  - 設定 `STORAGE_DRIVER=s3` 後，講義原檔改存 Cloudflare R2 / AWS S3 / MinIO，資料庫只存路徑，不再把整個檔案塞進 PostgreSQL BYTEA。
  - 下載（`/download`）與影音預覽改為 302 導向 **5 分鐘有效的簽章網址**，檔案流量不經過 Render，影片可用 Range 快轉。PDF / 圖片預覽仍由後端代理，避免前端 pdf.js 遇到跨網域問題。
  - 新 API `GET /api/documents/:id/signed-url`：取得簽章下載網址（僅物件儲存模式）。
  - 物件 key 一樣有路徑穿越防護。
- **PostgreSQL 背景工作佇列**（新增 `backend/src/jobs/jobQueue.js`、`backend/src/jobs/worker.js`、`backend/src/worker.js`、資料表 `processing_jobs`）
  - 上傳與重新解析改為排入佇列，由 Worker 執行 OCR / 影片轉錄，不再在 HTTP 請求裡直接跑。
  - 使用 `FOR UPDATE SKIP LOCKED`，多個 Worker 同時執行也不會重複處理；不需要額外架 Redis。
  - 失敗自動重試（最多 3 次，間隔 30 秒、60 秒、120 秒）；檔案遺失、雜湊不符等錯誤不重試。
  - Worker 當機或 Render 重啟時，卡住超過 30 分鐘的工作會被自動接手，文件不會永遠卡在「處理中」。
  - 使用者交給背景工作的 Groq API Key 以 AES-256-GCM 加密存放（新增 `backend/src/utils/secretBox.js`），工作結束即刪除。
  - 新 API `GET /api/documents/:id/job`：查詢文件的解析工作狀態與重試次數。
  - 新指令 `npm run worker`：獨立 Worker 行程（Render Background Worker 用）。
- **`render.yaml`（Infrastructure as Code）**：Render Blueprint 一鍵建立 PostgreSQL + Web 服務，`SESSION_SECRET` 自動產生；選用的獨立 Worker 已寫好範本。
- **測試**：`backend/tests/storage-s3.test.js`（11 項）、`backend/tests/jobQueue.test.js`（9 項）。

### 變更
- 儲存層介面新增 `readFile`、`openStream`、`withLocalFile`、`exists`、`getSignedUrl`，本機與 S3 共用；解析流程、下載、預覽、重新解析改用這組介面（`pipelineService.js`、`documentService.js`、`routes/documents.js`）。
- 本機儲存模式行為不變（磁碟 + BYTEA 備援）。
- Web 伺服器啟動後預設會在同一行程內跑 Worker（`RUN_WORKER_IN_PROCESS`，預設開啟），免費方案不用另外開服務。

### 部署注意
| 變數 | 必填 | 說明 |
|---|---|---|
| `STORAGE_DRIVER` | 否 | `local`（預設）或 `s3` |
| `S3_BUCKET` | s3 模式必填 | Bucket 名稱 |
| `S3_ENDPOINT` | R2 必填 | 例如 `https://<帳號ID>.r2.cloudflarestorage.com` |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | s3 模式必填 | R2 API Token 或 AWS IAM 金鑰 |
| `S3_REGION` | 否 | 預設 `auto`（R2）；AWS 填實際區域如 `ap-northeast-1` |
| `S3_FORCE_PATH_STYLE` | 否 | MinIO 設 `true` |
| `S3_SIGNED_URL_TTL` | 否 | 簽章網址有效秒數，預設 300 |
| `RUN_WORKER_IN_PROCESS` | 否 | 另開獨立 Worker 時設 `false` |
| `JOB_ENCRYPTION_KEY` | 建議 | 加密背景工作參數的金鑰；未設定沿用 `SESSION_SECRET`。Web 與 Worker 必須相同 |

- 切換到 `s3` 前已上傳的舊檔仍在 PostgreSQL BYTEA，可以照常下載與預覽（有備援）；新上傳的檔案才會進物件儲存。
- 資料表 `processing_jobs` 會在啟動時自動建立（冪等遷移）。

### 測試
- 後端測試 157 項全數通過（原有 137 項 + 新增 20 項）。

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
