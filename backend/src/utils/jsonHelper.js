/**
 * 清理字串中的非法未跳脫控制字元與無效反斜線跳脫（例如 LaTeX 的 \neq、\frac）
 */
function sanitizeJsonStrings(input) {
  let out = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];

    if (!inString) {
      if (ch === '"') {
        inString = true;
      }
      out += ch;
      continue;
    }

    if (escaped) {
      const rest = input.slice(i);
      const isLatexEscapeCollision = /^(?:frac|forall|neq|nabla|times|text|theta|tau|tfrac|right|rho|binom|beta|bar)\b/.test(rest);
      const isValidSimple = !isLatexEscapeCollision && (ch === '"' || ch === '\\' || ch === '/' || ch === 'b' || ch === 'f' || ch === 'n' || ch === 'r' || ch === 't');
      const isValidUnicode = ch === 'u' && /^[0-9a-fA-F]{4}$/.test(input.slice(i + 1, i + 5));
      if (isValidSimple || isValidUnicode) {
        out += `\\${ch}`;
      } else {
        // 無效跳脫或 LaTeX 指令（如 \alpha, \frac, \neq）將反斜線跳脫為 \\
        out += `\\\\${ch}`;
      }
      escaped = false;
      continue;
    }

    if (ch === '\\') {
      escaped = true;
      continue;
    }

    if (ch === '"') {
      inString = false;
      out += ch;
      continue;
    }

    if (ch === '\n') {
      out += '\\n';
    } else if (ch === '\r') {
      out += '\\r';
    } else if (ch === '\t') {
      out += '\\t';
    } else if (ch.charCodeAt(0) < 0x20) {
      // 忽略其他非法控制字元
    } else {
      out += ch;
    }
  }

  return out;
}

/**
 * 計算字串外尚未閉合的括號堆疊與字串狀態
 */
function scanJsonState(str) {
  const stack = [];
  let inString = false;
  let escaped = false;
  let lastCommaOutside = -1;

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      stack.push('}');
    } else if (ch === '[') {
      stack.push(']');
    } else if (ch === '}' || ch === ']') {
      if (stack.length > 0 && stack[stack.length - 1] === ch) {
        stack.pop();
      }
    } else if (ch === ',') {
      lastCommaOutside = i;
    }
  }

  return { stack, inString, lastCommaOutside };
}

/**
 * 嘗試自動修補被截斷的 JSON 尾端（閉合未完成字串與陣列/物件大括號）
 */
function repairTruncatedJson(str) {
  let candidate = str.trim();
  let state = scanJsonState(candidate);

  if (state.inString) {
    candidate += '"';
  }

  // 移除尾端不完整的 key（如 ,"summary": 或 ,"summary"）與尾隨逗號
  candidate = candidate
    .replace(/,\s*"[^"]*"\s*:\s*$/g, '')
    .replace(/,\s*"[^"]*"\s*$/g, '')
    .replace(/,\s*$/g, '');

  state = scanJsonState(candidate);
  if (state.stack.length > 0) {
    candidate += state.stack.slice().reverse().join('');
  }
  candidate = candidate.replace(/,\s*([\]}])/g, '$1');

  try {
    return JSON.parse(candidate);
  } catch {
    // 若尾端元素在數值或布林中途截斷，退回最後一個完整逗號再閉合括號
    const fallbackState = scanJsonState(str);
    if (fallbackState.lastCommaOutside > 0) {
      let trimmed = str.slice(0, fallbackState.lastCommaOutside).trim();
      const trimmedState = scanJsonState(trimmed);
      trimmed += trimmedState.stack.slice().reverse().join('');
      trimmed = trimmed.replace(/,\s*([\]}])/g, '$1');
      return JSON.parse(trimmed);
    }
    throw new Error('UNRECOVERABLE_TRUNCATED_JSON');
  }
}

/**
 * 強健的 LLM JSON 容錯解析器：
 * 1. 去除 Markdown 圍欄並擷取 JSON 主體
 * 2. 清理字串內非法控制字元與無效反斜線跳脫
 * 3. 移除尾隨逗號
 * 4. 若仍失敗則自動修補截斷的尾端括號
 * @param {string} rawText
 * @returns {any}
 */
export function safeParseLLMJson(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    throw new Error('EMPTY_LLM_RESPONSE');
  }

  let text = rawText.trim();
  // 1. 去除前後 Markdown 圍欄
  const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)(?:\s*```|$)/i);
  if (fenceMatch && fenceMatch[1] && text.startsWith('```')) {
    text = fenceMatch[1].trim();
  } else {
    text = text.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
  }

  // 擷取最外層 { ... } 或 [ ... ] 起點
  const firstObj = text.indexOf('{');
  const firstArr = text.indexOf('[');
  let startIdx = -1;
  if (firstObj !== -1 && firstArr !== -1) {
    startIdx = Math.min(firstObj, firstArr);
  } else {
    startIdx = Math.max(firstObj, firstArr);
  }

  if (startIdx === -1) {
    throw new Error('NO_JSON_STRUCTURE_FOUND');
  }
  text = text.slice(startIdx);

  // 若尾端有額外說明文字且主體已閉合，裁掉最後一個 } 或 ] 之後的非 JSON 文字
  const openChar = text[0];
  const closeChar = openChar === '{' ? '}' : ']';
  const lastClose = text.lastIndexOf(closeChar);
  const initialState = scanJsonState(text);
  if (initialState.stack.length === 0 && lastClose !== -1) {
    text = text.slice(0, lastClose + 1);
  }

  // 2. 清理非法控制字元與無效反斜線跳脫
  let cleaned = sanitizeJsonStrings(text);

  // 3. 移除尾隨逗號
  cleaned = cleaned.replace(/,\s*([\]}])/g, '$1');

  try {
    return JSON.parse(cleaned);
  } catch {
    // 4. 嘗試修補截斷的 JSON
    return repairTruncatedJson(cleaned);
  }
}
