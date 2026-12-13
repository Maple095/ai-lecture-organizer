/**
 * 寄信服務（使用 Resend HTTP API，不需額外安裝套件）
 *
 * 需要的環境變數：
 * - RESEND_API_KEY：Resend 後台建立的 API Key
 * - MAIL_FROM：寄件者，例如「AI 講義知識庫 <noreply@your-domain.com>」
 *   （尚未驗證網域時可用 Resend 提供的 onboarding@resend.dev 測試）
 */
export function isMailConfigured() {
  return Boolean(process.env.RESEND_API_KEY && process.env.MAIL_FROM);
}

export async function sendMail({ to, subject, text, html }) {
  if (!isMailConfigured()) {
    const err = new Error('MAIL_NOT_CONFIGURED: 未設定 RESEND_API_KEY / MAIL_FROM');
    err.code = 'MAIL_NOT_CONFIGURED';
    throw err;
  }

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
    },
    body: JSON.stringify({
      from: process.env.MAIL_FROM,
      to: [to],
      subject,
      text,
      html,
    }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`MAIL_SEND_FAILED: HTTP ${response.status} ${body.slice(0, 200)}`);
  }
  return true;
}

export async function sendPasswordResetMail({ to, displayName, token }) {
  const name = displayName || '同學';
  const text = [
    `${name} 您好：`,
    '',
    '我們收到了您在「AI 雲端講義知識庫」重設密碼的申請。',
    `您的重設驗證碼是：${token}`,
    '',
    '請回到登入頁的「忘記密碼」畫面貼上此驗證碼，15 分鐘內有效。',
    '如果這不是您本人的操作，請忽略這封信，您的密碼不會被更改。',
  ].join('\n');

  const html = `
    <p>${escapeHtml(name)} 您好：</p>
    <p>我們收到了您在「AI 雲端講義知識庫」重設密碼的申請。</p>
    <p>您的重設驗證碼是：</p>
    <p style="font-size:20px;font-weight:bold;font-family:monospace;letter-spacing:1px">${escapeHtml(token)}</p>
    <p>請回到登入頁的「忘記密碼」畫面貼上此驗證碼，15 分鐘內有效。</p>
    <p style="color:#666">如果這不是您本人的操作，請忽略這封信，您的密碼不會被更改。</p>
  `;

  return sendMail({ to, subject: '【AI 講義知識庫】密碼重設驗證碼', text, html });
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
