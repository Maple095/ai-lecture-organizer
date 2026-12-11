import { config } from '../config/index.js';

/**
 * 標準化構建 Chat Completions API 完整請求端點
 * 保留子路徑（如 /v1beta/openai/），去除結尾多餘斜線，避免雙斜線或根路徑覆蓋
 * 自動相容常見 AI 服務商（Google Gemini, OpenAI, Groq, DeepSeek 等）
 * @param {string} baseUrl
 * @returns {string} 完整的 /chat/completions URL
 */
export function resolveChatCompletionUrl(baseUrl) {
  if (!baseUrl || typeof baseUrl !== 'string' || !baseUrl.trim()) {
    return 'https://api.openai.com/v1/chat/completions';
  }
  let sanitized = baseUrl.trim().replace(/\/+$/, '');

  // 1. Google Gemini 特殊路徑自動補齊 (/v1beta/openai)
  if (sanitized.includes('generativelanguage.googleapis.com')) {
    if (!sanitized.includes('/openai')) {
      if (sanitized.endsWith('/v1beta') || sanitized.endsWith('/v1')) {
        sanitized = `${sanitized}/openai`;
      } else {
        sanitized = `${sanitized}/v1beta/openai`;
      }
    }
  }

  // 2. OpenAI 缺少 /v1 自動補全
  if (sanitized === 'https://api.openai.com') {
    sanitized = 'https://api.openai.com/v1';
  }

  // 3. Groq 缺少 /openai/v1 自動補全
  if (sanitized === 'https://api.groq.com') {
    sanitized = 'https://api.groq.com/openai/v1';
  }

  if (sanitized.endsWith('/chat/completions')) {
    return sanitized;
  }
  return `${sanitized}/chat/completions`;
}

/**
 * Gemini 模型名稱標準化：移除 models/ 前綴；已停用的 gemini-1.5-* / gemini-pro 或誤用 gpt-* 一律改用 gemini-2.5-flash，避免 404
 */
export const GEMINI_DEFAULT_MODEL = 'gemini-2.5-flash';
export function resolveGeminiModel(model) {
  let m = (model || '').trim().replace(/^models\//, '');
  if (!m || m.startsWith('gpt-') || /^gemini-1\.5/.test(m) || m === 'gemini-pro' || m === 'gemini-1.0-pro') {
    return GEMINI_DEFAULT_MODEL;
  }
  return m;
}

/**
 * 從各家錯誤回應 (物件或 Gemini 的陣列包裝) 取出錯誤訊息
 */
export function extractProviderErrorMessage(errJson) {
  const first = Array.isArray(errJson) ? errJson[0] : errJson;
  return first?.error?.message || first?.message || null;
}

/**
 * OpenAI 相容之通用 AI 模型適配器 (支援 OpenAI, Gemini, DeepSeek, Ollama 等)
 */
export class AiProviderAdapter {
  constructor(options = {}) {
    this.apiKey = options.apiKey || config.ai.apiKey;
    this.baseUrl = (options.baseUrl || config.ai.baseUrl || '').trim();
    this.model = options.model || config.ai.model;
  }

  /**
   * 呼叫 Chat Completions API
   * @param {Object} params
   * @param {Array<{ role: string, content: string }>} params.messages
   * @param {number} [params.temperature=0.2]
   * @param {number} [params.maxTokens=1500]
   * @returns {Promise<{ content: string, usage: Object, model: string }>}
   */
  async generateChatCompletion({ messages, temperature = 0.2, maxTokens = 1500, modelOverride = null, timeoutMs = 30000, responseFormat = null }) {
    if (!this.apiKey) {
      throw new Error('MISSING_API_KEY: 未設定 DEFAULT_AI_API_KEY / OPENAI_API_KEY 環境變數，且未於前端提供自訂 API Key');
    }

    const endpoint = resolveChatCompletionUrl(this.baseUrl);

    // Gemini 端點：自動修正無效/已停用模型名稱 (例如 gemini-1.5-flash 已下架會回 404)
    let targetModel = modelOverride || this.model;
    if (endpoint.includes('generativelanguage.googleapis.com')) {
      targetModel = resolveGeminiModel(targetModel);
    }

    // 發出請求前明確記錄日誌 (提供 Render Logs 追蹤真實請求路徑與模型)
    console.log(`[AI Request] Target URL: ${endpoint}, Model: ${targetModel}`);

    const payload = {
      model: targetModel,
      messages,
      temperature,
      max_tokens: maxTokens,
    };
    if (responseFormat) {
      payload.response_format = responseFormat;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!response.ok) {
        // 若供應商不支援 response_format: json_object (HTTP 400/422)，自動降級移除該參數重試
        if (responseFormat && (response.status === 400 || response.status === 422)) {
          console.warn(`[AI Provider] response_format rejected (HTTP ${response.status}), falling back without response_format`);
          return await this.generateChatCompletion({
            messages,
            temperature,
            maxTokens,
            modelOverride,
            timeoutMs,
            responseFormat: null,
          });
        }

        let errMessage = `HTTP ${response.status} ${response.statusText}`;
        let details = null;
        try {
          const errJson = await response.json();
          details = errJson;
          const msg = extractProviderErrorMessage(errJson);
          if (msg) {
            errMessage = `${msg} (HTTP ${response.status}, model: ${targetModel})`;
          }
        } catch {
          try {
            const rawText = await response.text();
            if (rawText) errMessage += ` - ${rawText.slice(0, 300)}`;
          } catch {}
        }
        console.error(`[AI Error Response] Status: ${response.status}, Target URL: ${endpoint}, Model: ${targetModel}, Detail:`, details || errMessage);
        const providerErr = new Error(`AI_PROVIDER_ERROR: ${errMessage}`);
        providerErr.status = response.status;
        providerErr.model = targetModel;
        providerErr.endpoint = endpoint;
        throw providerErr;
      }

      const json = await response.json();
      const choice = json.choices && json.choices[0];
      if (!choice || !choice.message) {
        throw new Error('AI_INVALID_RESPONSE: AI 回應內容為空');
      }

      return {
        content: choice.message.content.trim(),
        usage: json.usage || {},
        model: json.model || targetModel,
      };
    } catch (err) {
      if (err.name === 'AbortError') {
        throw new Error(`AI_TIMEOUT: AI 模型伺服器回應逾時 (${Math.round(timeoutMs / 1000)}s)`);
      }
      throw err;
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * 串流呼叫 Chat Completions API (stream: true)
   */
  async *generateChatCompletionStream({ messages, temperature = 0.2, maxTokens = 1500, modelOverride = null, timeoutMs = 45000 }) {
    if (!this.apiKey) {
      throw new Error('MISSING_API_KEY: 未設定 DEFAULT_AI_API_KEY / OPENAI_API_KEY 環境變數，且未於前端提供自訂 API Key');
    }

    const endpoint = resolveChatCompletionUrl(this.baseUrl);
    let targetModel = modelOverride || this.model;
    if (endpoint.includes('generativelanguage.googleapis.com')) {
      targetModel = resolveGeminiModel(targetModel);
    }

    console.log(`[AI Stream Request] Target URL: ${endpoint}, Model: ${targetModel}`);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: targetModel,
          messages,
          temperature,
          max_tokens: maxTokens,
          stream: true,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        // 若供應商不支援 response_format: json_object (HTTP 400/422)，自動降級移除該參數重試
        if (responseFormat && (response.status === 400 || response.status === 422)) {
          console.warn(`[AI Provider] response_format rejected (HTTP ${response.status}), falling back without response_format`);
          return await this.generateChatCompletion({
            messages,
            temperature,
            maxTokens,
            modelOverride,
            timeoutMs,
            responseFormat: null,
          });
        }

        let errMessage = `HTTP ${response.status} ${response.statusText}`;
        try {
          const errJson = await response.json();
          const msg = extractProviderErrorMessage(errJson);
          if (msg) errMessage = `${msg} (HTTP ${response.status}, model: ${targetModel})`;
        } catch {}
        const providerErr = new Error(`AI_PROVIDER_ERROR: ${errMessage}`);
        providerErr.status = response.status;
        providerErr.model = targetModel;
        providerErr.endpoint = endpoint;
        throw providerErr;
      }

      if (!response.body || typeof response.body.getReader !== 'function') {
        const json = await response.json();
        const text = json?.choices?.[0]?.message?.content || '';
        if (text) yield { text, model: json.model || targetModel };
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const parsed = JSON.parse(payload);
            const delta = parsed?.choices?.[0]?.delta?.content;
            if (typeof delta === 'string' && delta.length > 0) {
              yield { text: delta, model: parsed.model || targetModel };
            }
          } catch {
            // ignore partial SSE JSON
          }
        }
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        throw new Error(`AI_TIMEOUT: AI 串流回應逾時 (${Math.round(timeoutMs / 1000)}s)`);
      }
      throw err;
    } finally {
      clearTimeout(timeout);
    }
  }
}

export const aiProvider = new AiProviderAdapter();
