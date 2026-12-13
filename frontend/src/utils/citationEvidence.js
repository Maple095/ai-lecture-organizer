/**
 * 引用證據比對（純函式，前端與後端測試共用）
 *
 * AI 回答中的一句話後面標了 [來源 N]，這裡找出來源 N 原文裡「實際支撐這句話」的句子，
 * 讓預覽面板可以精確標亮，而不是整段反白。
 *
 * 作法：把句子切成「中文雙字詞 + 英文單字」的集合，計算 AI 句子有多少比例出現在原文句子裡，
 * 取分數最高的句子（必要時連同相鄰的第二句）。
 */

const CITATION_MARK = /[[【［]\s*來源\s*(\d+)\s*[\]】］]/g;

const STOP_TERMS = new Set(['的是', '是一', '一個', '可以', '以及', '因此', '所以', '就是', '我們', '這個', '進行', '透過', 'the', 'and', 'for', 'with', 'that', 'this']);

export function stripCitationMarks(text) {
  return String(text || '').replace(CITATION_MARK, '').replace(/\s+/g, ' ').replace(/\s+([。！？，、；：.,!?;:])/g, '$1').trim();
}

/** 中文取雙字詞、英文與數字取整個單字（小寫） */
export function termSet(text) {
  const terms = new Set();
  const clean = stripCitationMarks(text).toLowerCase();
  const words = clean.match(/[a-z0-9][a-z0-9_.+-]*/g) || [];
  words.forEach((w) => {
    if (w.length >= 2 && !STOP_TERMS.has(w)) terms.add(w);
  });
  const cjkRuns = clean.match(/[㐀-鿿]+/g) || [];
  cjkRuns.forEach((run) => {
    if (run.length === 1) return;
    for (let i = 0; i < run.length - 1; i += 1) {
      const bi = run.slice(i, i + 2);
      if (!STOP_TERMS.has(bi)) terms.add(bi);
    }
  });
  return terms;
}

/**
 * 依句末標點切句，保留每句在原文中的起訖位置（方便標亮）
 * @returns {{ text: string, start: number, end: number }[]}
 */
export function splitSentences(text) {
  const src = String(text || '');
  const out = [];
  let start = 0;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    const isEnd = '。！？!?；;\n'.includes(ch) || (ch === '.' && (i + 1 >= src.length || /\s/.test(src[i + 1])));
    if (isEnd || i === src.length - 1) {
      const end = i + 1;
      const raw = src.slice(start, end);
      const trimmedStart = start + (raw.length - raw.trimStart().length);
      const piece = src.slice(trimmedStart, end).trimEnd();
      if (piece.replace(/[。！？!?；;.\s]/g, '').length > 0) {
        out.push({ text: piece, start: trimmedStart, end: trimmedStart + piece.length });
      }
      start = end;
    }
  }
  return out;
}

/**
 * 從段落文字中找出帶有 [來源 num] 的那一句（去掉引用標記）
 */
export function extractCitedSentence(paragraphText, num, nth = 0) {
  const text = String(paragraphText || '');
  if (!text) return '';
  const target = Number(num);
  const sentences = splitSentences(text.replace(/\n+/g, ' '));
  // 同一段落可能多次引用同一個來源，nth 表示被點的是第幾個（從 0 開始）
  let seen = 0;
  for (let i = 0; i < sentences.length; i += 1) {
    const marks = [...sentences[i].text.matchAll(CITATION_MARK)].map((m) => Number(m[1]));
    const count = marks.filter((m) => m === target).length;
    if (count > 0 && seen + count <= nth) {
      seen += count;
      continue;
    }
    if (count > 0) {
      const own = stripCitationMarks(sentences[i].text);
      if (own.replace(/[。！？!?；;.\s]/g, '').length >= 2) return own;
      if (i > 0) return stripCitationMarks(sentences[i - 1].text);
    }
  }
  return stripCitationMarks(text).slice(0, 200);
}

/**
 * 找出原文中支撐 AI 句子的證據句
 * @param {string} claim AI 回答中的那句話（或使用者問題、心智圖節點）
 * @param {string} sourceText 被引用的原文段落
 * @returns {{ quotes: { text: string, start: number, end: number, score: number }[], score: number }}
 */
export function findEvidence(claim, sourceText, { maxQuotes = 2 } = {}) {
  const claimTerms = termSet(claim);
  const sentences = splitSentences(sourceText);
  if (claimTerms.size === 0 || sentences.length === 0) return { quotes: [], score: 0 };

  const scored = sentences.map((s, idx) => {
    const terms = termSet(s.text);
    let hit = 0;
    claimTerms.forEach((t) => {
      if (terms.has(t)) hit += 1;
    });
    // 主要看 AI 句子被原文覆蓋的比例，再用原文句子的精準度微調，避免長句佔便宜
    const coverage = hit / claimTerms.size;
    const precision = terms.size ? hit / terms.size : 0;
    return { ...s, idx, hit, score: coverage * 0.75 + precision * 0.25 };
  });

  const best = scored.reduce((a, b) => (b.score > a.score ? b : a));
  if (best.hit === 0) return { quotes: [], score: 0 };

  const quotes = [best];
  if (maxQuotes > 1) {
    const neighbors = [scored[best.idx - 1], scored[best.idx + 1]].filter(Boolean);
    const second = neighbors.sort((a, b) => b.score - a.score)[0];
    if (second && second.hit > 0 && second.score >= best.score * 0.6) quotes.push(second);
  }
  quotes.sort((a, b) => a.start - b.start);
  return {
    quotes: quotes.map(({ text, start, end, score }) => ({ text, start, end, score: Math.round(score * 100) / 100 })),
    score: Math.round(Math.min(1, best.score) * 100) / 100,
  };
}
