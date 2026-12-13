/**
 * 建立期末 Demo 用的範例帳號與示範資料
 *
 *   DEMO_PASSWORD='自訂密碼' npm run seed:demo
 *
 * - 帳號預設 demo@lecture-demo.local（可用 DEMO_EMAIL 修改）。
 * - 密碼一律由環境變數 DEMO_PASSWORD 提供，不寫在程式碼裡（repo 是公開的）；沒提供就隨機產生並印出。
 * - 可重複執行：每次都會重設密碼，並清空、重建這個帳號的示範資料，Demo 前跑一次就能回到乾淨狀態。
 *   只會動到範例帳號自己的資料。
 */
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { pool, query } from '../db/index.js';
import { runMigration } from '../db/migrate.js';
import { uploadDocument } from '../services/documentService.js';
import { processDocument } from '../services/pipelineService.js';
import { embedDocumentChunks, isSemanticSearchEnabled } from '../services/embeddingService.js';
import { addCards } from '../services/srsService.js';
import { createShare } from '../services/shareService.js';

const DEMO_EMAIL = (process.env.DEMO_EMAIL || 'demo@lecture-demo.local').toLowerCase();
const DEMO_NAME = process.env.DEMO_NAME || 'Demo 同學';
const APP_URL = (process.env.APP_URL || 'https://ai-lecture-organizer.onrender.com').replace(/\/+$/, '');

const COURSES = [
  {
    name: '雲端運算',
    code: 'CS401',
    color: '#2563eb',
    description: '期末 Demo 範例課程',
    docs: [
      {
        filename: '第一週-雲端服務模型.md',
        content: `# 雲端服務模型

## IaaS（基礎設施即服務）
提供虛擬機器、儲存空間與網路，使用者自行管理作業系統與應用程式。例如 AWS EC2、Google Compute Engine。
Hypervisor 讓一台實體主機同時執行多個 VM，達成資源共享與隔離。

## PaaS（平台即服務）
提供執行環境與資料庫，開發者只需部署程式碼，例如 Render、Heroku、Google App Engine。

## SaaS（軟體即服務）
直接透過瀏覽器使用完整軟體，例如 Gmail、Google Docs。

## 責任分擔模型
服務層級越高，雲端業者負責的範圍越大；使用者仍需負責自己的資料與帳號安全。
`,
      },
      {
        filename: '第二週-容器與虛擬化.md',
        content: `# 容器與虛擬化

## 虛擬機器 vs 容器
虛擬機器包含完整的客體作業系統，隔離性高但啟動較慢。
Docker 容器共用主機核心，映像檔較小，啟動只要幾秒，適合微服務架構。

## Kubernetes
負責容器的排程、自動擴展與自我修復。Pod 是最小部署單位，Deployment 管理副本數量，Service 提供穩定的網路入口。

## 自動擴展
Horizontal Pod Autoscaler 依 CPU 使用率增加或減少 Pod 數量，讓服務在尖峰時段維持穩定。
`,
      },
      {
        filename: '第三週-雲端儲存.md',
        content: `# 雲端儲存

## 物件儲存
Amazon S3、Cloudflare R2 以 bucket 與 key 存放檔案，適合大型講義、影片與備份，容量幾乎無上限。
可以產生短效的簽章網址（Presigned URL），讓使用者直接從物件儲存下載，流量不經過應用程式伺服器。

## 區塊儲存與檔案儲存
區塊儲存（如 EBS）掛載在虛擬機器上當硬碟使用；檔案儲存（如 EFS）可讓多台機器共用同一個目錄。

## 資料庫
關聯式資料庫（PostgreSQL）適合結構化資料與交易；pgvector 擴充套件可以存放向量，做語意搜尋。
`,
      },
    ],
  },
  {
    name: '資料庫系統',
    code: 'CS302',
    color: '#10b981',
    description: '',
    docs: [
      {
        filename: '正規化重點整理.txt',
        content: `第一正規化（1NF）：每個欄位只能存放單一值，不可有重複群組。
第二正規化（2NF）：符合 1NF，且非鍵屬性完全相依於整個主鍵，消除部分相依。
第三正規化（3NF）：符合 2NF，且非鍵屬性之間沒有遞移相依。
BCNF：每個決定因子都必須是候選鍵。
交易的 ACID 特性：原子性、一致性、隔離性、持久性。`,
      },
    ],
  },
];

const REVIEW_CARDS = [
  { front: 'IaaS、PaaS、SaaS 的差別是什麼？', back: 'IaaS 提供虛擬機器等基礎設施；PaaS 提供執行平台，只需部署程式碼；SaaS 直接提供完整軟體。', sourceDoc: '第一週-雲端服務模型.md' },
  { front: '容器和虛擬機器最大的差異？', back: '容器共用主機核心、啟動快、映像檔小；虛擬機器包含完整作業系統、隔離性較高。', sourceDoc: '第二週-容器與虛擬化.md' },
  { front: 'Kubernetes 的最小部署單位是什麼？', back: 'Pod', sourceDoc: '第二週-容器與虛擬化.md' },
  { front: '什麼是 Presigned URL？', back: '物件儲存產生的短效簽章網址，讓使用者直接下載檔案，流量不經過應用程式伺服器。', sourceDoc: '第三週-雲端儲存.md' },
  { front: '第三正規化（3NF）要消除什麼？', back: '非鍵屬性之間的遞移相依。', sourceDoc: '正規化重點整理.txt' },
];

async function main() {
  let password = process.env.DEMO_PASSWORD || '';
  let generated = false;
  if (!password) {
    password = crypto.randomBytes(9).toString('base64url');
    generated = true;
  }
  if (password.length < 8) throw new Error('DEMO_PASSWORD 至少要 8 個字元');

  await runMigration();

  // 1. 建立或重設範例帳號
  const passwordHash = await bcrypt.hash(password, 10);
  const userRes = await query(
    `INSERT INTO users (email, password_hash, display_name) VALUES ($1, $2, $3)
     ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, display_name = EXCLUDED.display_name, updated_at = NOW()
     RETURNING id;`,
    [DEMO_EMAIL, passwordHash, DEMO_NAME]
  );
  const userId = userRes.rows[0].id;

  // 2. 清空這個帳號舊的示範資料（只限範例帳號）
  for (const table of ['review_cards', 'course_shares', 'ai_usage_events', 'chat_sessions', 'notes', 'documents', 'courses']) {
    await query(`DELETE FROM ${table} WHERE user_id = $1;`, [userId]).catch(() => {});
  }

  // 3. 課程與講義（直接跑完整解析流程，Demo 時馬上能搜尋與問答）
  let firstCourseId = null;
  let docCount = 0;
  for (const course of COURSES) {
    const c = await query(
      `INSERT INTO courses (user_id, name, code, description, color) VALUES ($1, $2, $3, $4, $5) RETURNING id;`,
      [userId, course.name, course.code, course.description, course.color]
    );
    const courseId = c.rows[0].id;
    firstCourseId = firstCourseId || courseId;
    for (const doc of course.docs) {
      const buffer = Buffer.from(doc.content, 'utf8');
      const created = await uploadDocument({
        userId,
        courseId,
        file: { originalname: doc.filename, size: buffer.length, buffer, mimetype: 'text/plain' },
      });
      await processDocument(created.id);
      if (await isSemanticSearchEnabled()) {
        await embedDocumentChunks(created.id).catch((err) => console.warn(`[Seed] 向量建立失敗：${err.message}`));
      }
      docCount += 1;
    }
  }

  // 4. 間隔複習卡片（立刻到期，Demo 時可直接示範複習）
  await addCards({ userId, cards: REVIEW_CARDS.map((c) => ({ ...c, cardType: 'flashcard' })) });

  // 5. 雲端運算課程的分享連結（30 天有效）
  const share = await createShare({ userId, courseId: firstCourseId, expiresInDays: 30, allowDownload: true });

  console.log('\n========== Demo 範例帳號已就緒 ==========');
  console.log(`網址：${APP_URL}`);
  console.log(`帳號：${DEMO_EMAIL}`);
  console.log(`密碼：${generated ? `${password}（隨機產生，請記下來）` : '（使用你設定的 DEMO_PASSWORD）'}`);
  console.log(`示範資料：${COURSES.length} 門課、${docCount} 份講義、${REVIEW_CARDS.length} 張複習卡`);
  console.log(`分享連結（30 天）：${APP_URL}/share/${share.token}`);
  console.log('=========================================\n');
}

main()
  .then(() => pool.end())
  .catch(async (err) => {
    console.error('[Seed] 失敗：', err.message);
    await pool.end().catch(() => {});
    process.exit(1);
  });
