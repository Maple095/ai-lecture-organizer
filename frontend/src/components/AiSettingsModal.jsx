import React, { useState, useEffect } from 'react';
import { apiFetch } from '../utils/api';

const PROVIDER_PRESETS = {
  gemini: {
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    models: ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash'],
    defaultModel: 'gemini-3.8-flash',
    hint: '支援 Google AI Studio API Key (AIzaSy...)，自動套用 OpenAI 相容端點。',
  },
  groq: {
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    models: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'],
    defaultModel: 'openai/gpt-oss-120b',
    hint: '超高速推論平台，支援 gsk_... 金鑰。',
  },
  openrouter: {
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    models: ['openrouter/free'],
    defaultModel: 'openrouter/free',
    hint: '多模型路由聚合平台，支援 sk-or-... 金鑰。',
  },
  custom: {
    label: '自訂 (Custom)',
    baseUrl: '',
    models: [],
    defaultModel: 'gpt-4o-mini',
    hint: '自由填入任何 OpenAI 相容端點（OpenAI、DeepSeek、Ollama 等）。',
  },
};

export function readStoredAiSettings() {
  const savedModel = sessionStorage.getItem('custom_ai_model') || 'gpt-4o-mini';
  return {
    provider: sessionStorage.getItem('custom_ai_provider') || 'custom',
    apiKey: (sessionStorage.getItem('custom_ai_api_key') || '').trim(),
    baseUrl: (sessionStorage.getItem('custom_ai_base_url') || '').trim(),
    model: (/^gemini-1\.5/.test(savedModel) ? 'gemini-2.5-flash' : savedModel).trim(),
  };
}

export default function AiSettingsModal({ isOpen, onClose, onSaved }) {
  const [provider, setProvider] = useState('custom');
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('gpt-4o-mini');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null); // { ok: boolean, message: string }

  useEffect(() => {
    if (isOpen) {
      const current = readStoredAiSettings();
      setProvider(current.provider);
      setApiKey(current.apiKey);
      setBaseUrl(current.baseUrl);
      setModel(current.model);
      setTestResult(null);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  function applyPreset(key) {
    const preset = PROVIDER_PRESETS[key];
    setProvider(key);
    setTestResult(null);
    if (key !== 'custom') {
      setBaseUrl(preset.baseUrl);
      setModel(preset.defaultModel);
    }
  }

  function persistSettings() {
    const cleanKey = apiKey.trim();
    const cleanBase = baseUrl.trim();
    const cleanModel = model.trim() || 'gpt-4o-mini';

    sessionStorage.setItem('custom_ai_provider', provider);
    sessionStorage.setItem('custom_ai_api_key', cleanKey);
    sessionStorage.setItem('custom_ai_base_url', cleanBase);
    sessionStorage.setItem('custom_ai_model', cleanModel);
    setModel(cleanModel);
    setBaseUrl(cleanBase);
    setApiKey(cleanKey);

    if (onSaved) onSaved({ provider, apiKey: cleanKey, baseUrl: cleanBase, model: cleanModel });
  }

  function handleSaveAndClose(e) {
    e.preventDefault();
    persistSettings();
    onClose();
  }

  function handleReset() {
    setProvider('custom');
    setApiKey('');
    setBaseUrl('');
    setModel('gpt-4o-mini');
    setTestResult(null);
    sessionStorage.removeItem('custom_ai_provider');
    sessionStorage.removeItem('custom_ai_api_key');
    sessionStorage.removeItem('custom_ai_base_url');
    sessionStorage.removeItem('custom_ai_model');
    if (onSaved) onSaved({ provider: 'custom', apiKey: '', baseUrl: '', model: 'gpt-4o-mini' });
  }

  async function handleTestConnection() {
    persistSettings();
    setTesting(true);
    setTestResult(null);

    try {
      const payload = {
        question: '連線測試（請簡短回覆 OK）',
      };
      if (apiKey.trim()) {
        payload.apiKey = apiKey.trim();
        if (baseUrl.trim()) payload.baseUrl = baseUrl.trim();
        if (model.trim()) payload.model = model.trim();
      }

      const res = await apiFetch('/api/chat/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();

      if (!res.ok || !json.success) {
        setTestResult({
          ok: false,
          message: json.error?.message || `連線失敗 (HTTP ${res.status})`,
        });
        return;
      }

      if (json.data?.hasSufficientContext) {
        setTestResult({
          ok: true,
          message: `連線成功！模型 (${json.data.model || model.trim()}) 回應正常。`,
        });
      } else {
        setTestResult({
          ok: true,
          message: 'API 端點與設定格式驗證成功（目前尚無講義片段，上傳講義後即可正式呼叫模型）。',
        });
      }
    } catch (err) {
      setTestResult({
        ok: false,
        message: `連線失敗：${err.message}`,
      });
    } finally {
      setTesting(false);
    }
  }

  const activePreset = PROVIDER_PRESETS[provider] || PROVIDER_PRESETS.custom;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 23, 42, 0.55)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 100,
        padding: '1rem',
      }}
      onClick={onClose}
    >
      <div
        className="card"
        style={{ width: '100%', maxWidth: '560px', maxHeight: '90vh', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
          <div>
            <h3 style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--primary)' }}>
              ⚙️ AI 模型與 API 設定
            </h3>
            <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
              金鑰僅暫存於瀏覽器 Session 記憶體，不會寫入後端資料庫。
            </p>
          </div>
          <button type="button" className="secondary" onClick={onClose} style={{ padding: '0.3rem 0.65rem' }}>
            ✕
          </button>
        </div>

        {/* 平台快速預設按鈕 */}
        <div style={{ marginBottom: '1rem' }}>
          <div style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-muted)', marginBottom: '0.45rem' }}>
            一鍵切換 AI 平台預設：
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '0.4rem' }}>
            {Object.entries(PROVIDER_PRESETS).map(([key, item]) => {
              const active = provider === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => applyPreset(key)}
                  style={{
                    padding: '0.45rem 0.4rem',
                    fontSize: '0.76rem',
                    fontWeight: 600,
                    borderRadius: '8px',
                    backgroundColor: active ? 'var(--primary-light)' : 'var(--surface-muted)',
                    color: active ? 'var(--primary)' : 'var(--text-main)',
                    border: active ? '1px solid var(--primary)' : '1px solid var(--border-color)',
                  }}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
          <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)', marginTop: '0.4rem' }}>
            {activePreset.hint}
          </div>
        </div>

        <form onSubmit={handleSaveAndClose} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          <div>
            <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, marginBottom: '0.3rem' }}>
              API Key（選填，未填則使用伺服器預設環境）
            </label>
            <input
              type="password"
              placeholder="sk-... / AIzaSy... / gsk_..."
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: '8px', fontSize: '0.85rem' }}
            />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, marginBottom: '0.3rem' }}>
              API Base URL
            </label>
            <input
              type="text"
              placeholder="https://api.openai.com/v1"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: '8px', fontSize: '0.85rem' }}
            />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, marginBottom: '0.3rem' }}>
              模型名稱（送出時自動去除前後空白）
            </label>
            {activePreset.models.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginBottom: '0.45rem' }}>
                {activePreset.models.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setModel(m)}
                    style={{
                      padding: '0.2rem 0.55rem',
                      fontSize: '0.74rem',
                      borderRadius: '9999px',
                      backgroundColor: model.trim() === m ? 'var(--primary)' : 'var(--surface-muted)',
                      color: model.trim() === m ? '#ffffff' : 'var(--text-main)',
                      border: '1px solid var(--border-color)',
                    }}
                  >
                    {m}
                  </button>
                ))}
              </div>
            )}
            <input
              type="text"
              placeholder="例如：gemini-3.8-flash / gpt-4o-mini"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: '8px', fontSize: '0.85rem' }}
            />
          </div>

          {testResult && (
            <div style={{
              padding: '0.6rem 0.8rem',
              borderRadius: '8px',
              fontSize: '0.8rem',
              fontWeight: 500,
              backgroundColor: testResult.ok ? 'var(--success-bg)' : 'var(--danger-bg)',
              color: testResult.ok ? 'var(--success)' : 'var(--danger)',
              border: `1px solid ${testResult.ok ? 'var(--success)' : 'var(--danger)'}`,
              display: 'flex',
              alignItems: 'center',
              gap: '0.45rem',
            }}>
              <span>{testResult.ok ? '🟢' : '🔴'}</span>
              <span>{testResult.message}</span>
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginTop: '0.25rem' }}>
            <div style={{ display: 'flex', gap: '0.45rem' }}>
              <button
                type="button"
                className="secondary"
                onClick={handleTestConnection}
                disabled={testing}
                style={{ fontSize: '0.82rem' }}
              >
                {testing ? '⏳ 測試中...' : '🔌 測試連線'}
              </button>
              <button
                type="button"
                className="secondary"
                onClick={handleReset}
                style={{ fontSize: '0.82rem', color: 'var(--danger)' }}
              >
                清除重置
              </button>
            </div>
            <button type="submit" className="primary" style={{ fontSize: '0.85rem' }}>
              儲存設定
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
