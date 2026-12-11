import React, { useState, useEffect } from 'react';
import { apiFetch } from '../utils/api';

export const AI_CONFIG_STORAGE_KEY = 'ai_lecture_organizer_ai_config';

const PROVIDER_PRESETS = {
  gemini: {
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    defaultModel: 'gemini-2.5-flash',
    hint: 'Google 官方多模態模型，支援 AIza... 金鑰。',
  },
  claude: {
    label: 'Claude',
    baseUrl: 'https://api.anthropic.com/v1',
    models: ['claude-sonnet-4-6', 'claude-haiku-4-5-20251001'],
    defaultModel: 'claude-sonnet-4-6',
    hint: 'Anthropic Claude 系列模型，支援 sk-ant-... 金鑰。',
  },
  gpt: {
    label: 'GPT',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-4o-mini', 'gpt-4.1'],
    defaultModel: 'gpt-4o-mini',
    hint: 'OpenAI 官方 GPT 系列模型，支援 sk-... 金鑰。',
  },
  groq: {
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    models: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'],
    defaultModel: 'openai/gpt-oss-120b',
    hint: '超高速推論平台，支援 gsk_... 金鑰。',
  },
};

export function detectProviderFromBaseUrl(baseUrl, fallbackProvider = 'gpt') {
  const url = (baseUrl || '').toLowerCase();
  if (url.includes('generativelanguage.googleapis.com')) return 'gemini';
  if (url.includes('api.anthropic.com')) return 'claude';
  if (url.includes('api.openai.com')) return 'gpt';
  if (url.includes('api.groq.com')) return 'groq';
  return PROVIDER_PRESETS[fallbackProvider] ? fallbackProvider : 'gpt';
}

export function readStoredAiSettings() {
  try {
    const raw = localStorage.getItem(AI_CONFIG_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const rawModel = typeof parsed.model === 'string' ? parsed.model : 'gpt-4o-mini';
      const baseUrl = (parsed.baseUrl || '').trim();
      return {
        provider: detectProviderFromBaseUrl(baseUrl, parsed.provider || 'gpt'),
        apiKey: (parsed.apiKey || '').trim(),
        baseUrl,
        model: (/^gemini-1\.5/.test(rawModel) ? 'gemini-2.5-flash' : rawModel).trim() || 'gpt-4o-mini',
      };
    }
  } catch {
    // ignore malformed localStorage
  }

  // 向下相容舊版 sessionStorage
  const savedModel = sessionStorage.getItem('custom_ai_model') || 'gpt-4o-mini';
  const savedBaseUrl = (sessionStorage.getItem('custom_ai_base_url') || '').trim();
  return {
    provider: detectProviderFromBaseUrl(savedBaseUrl, sessionStorage.getItem('custom_ai_provider') || 'gpt'),
    apiKey: (sessionStorage.getItem('custom_ai_api_key') || '').trim(),
    baseUrl: savedBaseUrl,
    model: (/^gemini-1\.5/.test(savedModel) ? 'gemini-2.5-flash' : savedModel).trim(),
  };
}

export function saveStoredAiSettings({ provider = 'gpt', baseUrl = '', apiKey = '', model = 'gpt-4o-mini' }) {
  const normalizedBaseUrl = (baseUrl || '').trim();
  const normalized = {
    provider: detectProviderFromBaseUrl(normalizedBaseUrl, provider),
    baseUrl: normalizedBaseUrl,
    apiKey: (apiKey || '').trim(),
    model: (model || '').trim() || 'gpt-4o-mini',
  };
  localStorage.setItem(AI_CONFIG_STORAGE_KEY, JSON.stringify(normalized));
  return normalized;
}

export function clearStoredAiSettings() {
  localStorage.removeItem(AI_CONFIG_STORAGE_KEY);
  sessionStorage.removeItem('custom_ai_provider');
  sessionStorage.removeItem('custom_ai_api_key');
  sessionStorage.removeItem('custom_ai_base_url');
  sessionStorage.removeItem('custom_ai_model');
}

export default function AiSettingsModal({ isOpen, onClose, onSaved }) {
  const [provider, setProvider] = useState('gpt');
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('gpt-4o-mini');
  const [showApiKey, setShowApiKey] = useState(false);
  const [hasSavedKey, setHasSavedKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null); // { ok: boolean, message: string }

  useEffect(() => {
    if (isOpen) {
      const current = readStoredAiSettings();
      setProvider(current.provider);
      setApiKey(current.apiKey);
      setBaseUrl(current.baseUrl);
      setModel(current.model);
      setHasSavedKey(Boolean(current.apiKey));
      setShowApiKey(false);
      setTestResult(null);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  function applyPreset(key) {
    const preset = PROVIDER_PRESETS[key];
    if (!preset) return;
    setProvider(key);
    setTestResult(null);
    setBaseUrl(preset.baseUrl);
    setModel(preset.defaultModel);
  }

  function persistSettings() {
    const saved = saveStoredAiSettings({ provider, baseUrl, apiKey, model });
    setApiKey(saved.apiKey);
    setBaseUrl(saved.baseUrl);
    setModel(saved.model);
    setHasSavedKey(Boolean(saved.apiKey));
    if (onSaved) onSaved(saved);
    return saved;
  }

  function handleSaveAndClose(e) {
    e.preventDefault();
    persistSettings();
    onClose();
  }

  function handleClearSaved() {
    clearStoredAiSettings();
    setProvider('gpt');
    setApiKey('');
    setBaseUrl('');
    setModel('gpt-4o-mini');
    setHasSavedKey(false);
    setShowApiKey(false);
    setTestResult({ ok: true, message: '已清除本機瀏覽器記憶的金鑰與設定。' });
    if (onSaved) onSaved({ provider: 'gpt', apiKey: '', baseUrl: '', model: 'gpt-4o-mini' });
  }

  async function handleTestConnection() {
    const saved = persistSettings();
    setTesting(true);
    setTestResult(null);

    try {
      const payload = {
        question: '連線測試（請簡短回覆 OK）',
      };
      if (saved.apiKey) {
        payload.apiKey = saved.apiKey;
        if (saved.baseUrl) payload.baseUrl = saved.baseUrl;
        if (saved.model) payload.model = saved.model;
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
          message: `連線成功！模型 (${json.data.model || saved.model}) 回應正常，設定已自動記憶。`,
        });
      } else {
        setTestResult({
          ok: true,
          message: 'API 端點與設定驗證成功並已自動記憶（目前尚無講義片段，上傳講義後即可呼叫模型）。',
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

  const activePreset = PROVIDER_PRESETS[provider] || PROVIDER_PRESETS.gpt;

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
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.85rem', gap: '0.5rem' }}>
          <div>
            <h3 style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--primary)' }}>
              ⚙️ AI 模型與 API 設定
            </h3>
            <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.15rem' }}>
              設定將安全記憶於本機瀏覽器 localStorage，重新整理頁面後自動載入。
            </p>
            <div style={{ marginTop: '0.45rem' }}>
              <span style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.3rem',
                fontSize: '0.73rem',
                fontWeight: 600,
                padding: '0.18rem 0.55rem',
                borderRadius: '9999px',
                backgroundColor: hasSavedKey ? 'var(--success-bg)' : 'var(--surface-muted)',
                color: hasSavedKey ? 'var(--success)' : 'var(--text-muted)',
                border: `1px solid ${hasSavedKey ? 'var(--success)' : 'var(--border-color)'}`,
              }}>
                {hasSavedKey ? '已在本機瀏覽器記憶金鑰 ✓' : '尚未設定自訂金鑰（使用伺服器預設）'}
              </span>
            </div>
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
            <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
              <input
                type={showApiKey ? 'text' : 'password'}
                placeholder="sk-... / AIzaSy... / gsk_..."
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                style={{ flex: 1, padding: '0.5rem 0.75rem', borderRadius: '8px', fontSize: '0.85rem' }}
              />
              <button
                type="button"
                className="secondary"
                onClick={() => setShowApiKey((prev) => !prev)}
                title={showApiKey ? '隱藏 API Key' : '顯示 API Key'}
                style={{ padding: '0.48rem 0.7rem', fontSize: '0.85rem', flexShrink: 0 }}
              >
                {showApiKey ? '🙈' : '👁️'}
              </button>
            </div>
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
                      backgroundColor: model.trim() === m ? 'var(--user-bubble-bg)' : 'var(--surface-muted)',
                      color: model.trim() === m ? 'var(--user-bubble-text)' : 'var(--text-main)',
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
                onClick={handleClearSaved}
                style={{ fontSize: '0.82rem', color: 'var(--danger)' }}
              >
                🗑️ 清除記憶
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
