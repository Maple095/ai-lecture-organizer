import { apiFetch, safeParseJsonResponse } from './api';

/** 把卡片加入 SM-2 間隔複習排程；重複的卡片後端會自動略過 */
export async function addReviewCards(cards) {
  const res = await apiFetch('/api/reviews/cards', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cards }),
  });
  const json = await safeParseJsonResponse(res);
  window.dispatchEvent(new Event('review-cards-changed'));
  return json.data;
}

/** 測驗錯題轉成複習卡：正面是題目＋選項，背面是正確答案與解析 */
export function quizMistakeToCard(q) {
  const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
  const options = Array.isArray(q.options) ? q.options.map((o, i) => `${letters[i] || i + 1}. ${o}`).join('\n') : '';
  const answer = Array.isArray(q.options) ? q.options[q.correctIndex] : '';
  return {
    cardType: 'quiz',
    front: options ? `${q.question}\n\n${options}` : q.question,
    back: `正確答案：${letters[q.correctIndex] || ''} ${answer || ''}${q.explanation ? `\n\n${q.explanation}` : ''}`,
  };
}
