import React, { useState } from 'react';
import { useAuth } from '../context/AuthContext';

export default function AuthPanel({ onSuccess, embedded = false }) {
  const [isRegister, setIsRegister] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState('');

  const { login, register } = useAuth();

  async function handleSubmit(e) {
    e.preventDefault();
    setLocalError('');

    if (!email || !password) {
      setLocalError('請填寫所有必填欄位');
      return;
    }

    if (password.length < 8) {
      setLocalError('密碼長度需至少為 8 個字元');
      return;
    }

    try {
      setSubmitting(true);
      if (isRegister) {
        await register(email, password, displayName);
      } else {
        await login(email, password);
      }
      if (onSuccess) onSuccess();
    } catch (err) {
      setLocalError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div>
      {/* 登入 / 註冊切換標籤列 */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: '1fr 1fr',
        backgroundColor: '#f1f5f9',
        padding: '0.25rem',
        borderRadius: 'var(--radius)',
        marginBottom: '1.25rem',
      }}>
        <button
          type="button"
          onClick={() => { setIsRegister(false); setLocalError(''); }}
          style={{
            padding: '0.5rem',
            borderRadius: '6px',
            border: 'none',
            fontWeight: 600,
            fontSize: '0.875rem',
            backgroundColor: !isRegister ? '#ffffff' : 'transparent',
            color: !isRegister ? 'var(--primary)' : 'var(--text-muted)',
            boxShadow: !isRegister ? 'var(--shadow-sm)' : 'none',
          }}
        >
          使用者登入
        </button>
        <button
          type="button"
          onClick={() => { setIsRegister(true); setLocalError(''); }}
          style={{
            padding: '0.5rem',
            borderRadius: '6px',
            border: 'none',
            fontWeight: 600,
            fontSize: '0.875rem',
            backgroundColor: isRegister ? '#ffffff' : 'transparent',
            color: isRegister ? 'var(--primary)' : 'var(--text-muted)',
            boxShadow: isRegister ? 'var(--shadow-sm)' : 'none',
          }}
        >
          註冊新帳號
        </button>
      </div>

      {localError && (
        <div style={{
          backgroundColor: '#fef2f2',
          border: '1px solid #fecaca',
          color: 'var(--danger)',
          padding: '0.625rem 0.75rem',
          borderRadius: 'var(--radius)',
          fontSize: '0.875rem',
          marginBottom: '1rem',
          textAlign: 'left',
        }}>
          {localError}
        </div>
      )}

      <form onSubmit={handleSubmit} style={{ textAlign: 'left' }}>
        {isRegister && (
          <div style={{ marginBottom: '1rem' }}>
            <label style={{ display: 'block', fontSize: '0.875rem', fontWeight: 500, marginBottom: '0.375rem' }}>
              姓名 / 暱稱
            </label>
            <input
              type="text"
              placeholder="例如：張同學"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              style={{
                width: '100%',
                padding: '0.5rem 0.75rem',
                borderRadius: 'var(--radius)',
                border: '1px solid var(--border-color)',
                fontSize: '0.875rem',
                outline: 'none'
              }}
            />
          </div>
        )}

        <div style={{ marginBottom: '1rem' }}>
          <label style={{ display: 'block', fontSize: '0.875rem', fontWeight: 500, marginBottom: '0.375rem' }}>
            Email 電子郵件 <span style={{ color: 'var(--danger)' }}>*</span>
          </label>
          <input
            type="email"
            required
            placeholder="name@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            style={{
              width: '100%',
              padding: '0.5rem 0.75rem',
              borderRadius: 'var(--radius)',
              border: '1px solid var(--border-color)',
              fontSize: '0.875rem',
              outline: 'none'
            }}
          />
        </div>

        <div style={{ marginBottom: '1.25rem' }}>
          <label style={{ display: 'block', fontSize: '0.875rem', fontWeight: 500, marginBottom: '0.375rem' }}>
            密碼 (至少 8 個字元) <span style={{ color: 'var(--danger)' }}>*</span>
          </label>
          <input
            type="password"
            required
            placeholder="••••••••"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            style={{
              width: '100%',
              padding: '0.5rem 0.75rem',
              borderRadius: 'var(--radius)',
              border: '1px solid var(--border-color)',
              fontSize: '0.875rem',
              outline: 'none'
            }}
          />
        </div>

        <button
          type="submit"
          className="primary"
          disabled={submitting}
          style={{ width: '100%', padding: '0.625rem', fontSize: '0.925rem' }}
        >
          {submitting ? '處理中...' : isRegister ? '立即註冊並進入系統' : '登入系統'}
        </button>
      </form>

      {embedded && (
        <p style={{ marginTop: '1rem', fontSize: '0.75rem', color: 'var(--text-muted)', textAlign: 'center' }}>
          採用 JWT Token 與資料庫級多租戶資料隔離，保障個人講義安全。
        </p>
      )}
    </div>
  );
}
