import React, { useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../utils/api';

export default function AuthPanel({ onSuccess, embedded = false }) {
  const [mode, setMode] = useState('login'); // 'login' | 'register' | 'forgot'
  const [forgotStep, setForgotStep] = useState(1); // 1: 輸入 Email, 2: 輸入驗證碼與新密碼
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState('');
  const [infoMessage, setInfoMessage] = useState('');

  const { login, register } = useAuth();

  const isRegister = mode === 'register';
  const isForgot = mode === 'forgot';

  function switchMode(nextMode) {
    setMode(nextMode);
    setLocalError('');
    setInfoMessage('');
    if (nextMode === 'forgot') {
      setForgotStep(1);
      setResetToken('');
      setNewPassword('');
      setConfirmPassword('');
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setLocalError('');
    setInfoMessage('');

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

  async function handleRequestReset(e) {
    e.preventDefault();
    setLocalError('');
    setInfoMessage('');

    if (!email) {
      setLocalError('請輸入註冊時使用的 Email');
      return;
    }

    try {
      setSubmitting(true);
      const res = await apiFetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || '申請密碼重設失敗');
      }

      if (json.data?.resetToken) {
        setResetToken(json.data.resetToken);
        setInfoMessage(`已為您產生重設驗證碼（15 分鐘內有效）：${json.data.resetToken}`);
      } else {
        setInfoMessage('若該 Email 已註冊，重設驗證碼已發送（請查看信箱或後端伺服器日誌，15 分鐘內有效）。');
      }
      setForgotStep(2);
    } catch (err) {
      setLocalError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResetPassword(e) {
    e.preventDefault();
    setLocalError('');
    setInfoMessage('');

    if (!resetToken.trim()) {
      setLocalError('請輸入重設驗證碼');
      return;
    }
    if (newPassword.length < 8) {
      setLocalError('新密碼長度需至少為 8 個字元');
      return;
    }
    if (newPassword !== confirmPassword) {
      setLocalError('兩次輸入的新密碼不一致');
      return;
    }

    try {
      setSubmitting(true);
      const res = await apiFetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          token: resetToken.trim(),
          newPassword,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || '密碼重設失敗');
      }

      setMode('login');
      setPassword('');
      setResetToken('');
      setNewPassword('');
      setConfirmPassword('');
      setInfoMessage('密碼重設成功！請使用新密碼登入。');
    } catch (err) {
      setLocalError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div>
      {/* 登入 / 註冊切換標籤列 */}
      {!isForgot && (
        <div style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          backgroundColor: 'var(--surface-muted)',
          padding: '0.25rem',
          borderRadius: 'var(--radius)',
          marginBottom: '1.25rem',
        }}>
          <button
            type="button"
            onClick={() => switchMode('login')}
            style={{
              padding: '0.5rem',
              borderRadius: '6px',
              border: 'none',
              fontWeight: 600,
              fontSize: '0.875rem',
              backgroundColor: !isRegister ? 'var(--bg-surface)' : 'transparent',
              color: !isRegister ? 'var(--primary)' : 'var(--text-muted)',
              boxShadow: !isRegister ? 'var(--shadow-sm)' : 'none',
            }}
          >
            使用者登入
          </button>
          <button
            type="button"
            onClick={() => switchMode('register')}
            style={{
              padding: '0.5rem',
              borderRadius: '6px',
              border: 'none',
              fontWeight: 600,
              fontSize: '0.875rem',
              backgroundColor: isRegister ? 'var(--bg-surface)' : 'transparent',
              color: isRegister ? 'var(--primary)' : 'var(--text-muted)',
              boxShadow: isRegister ? 'var(--shadow-sm)' : 'none',
            }}
          >
            註冊新帳號
          </button>
        </div>
      )}

      {isForgot && (
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '1rem',
          paddingBottom: '0.5rem',
          borderBottom: '1px solid var(--border-color)',
        }}>
          <h4 style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--primary)', margin: 0 }}>
            🔑 重設登入密碼
          </h4>
          <button
            type="button"
            onClick={() => switchMode('login')}
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--primary)',
              fontSize: '0.8rem',
              cursor: 'pointer',
              padding: 0,
            }}
          >
            ← 返回登入
          </button>
        </div>
      )}

      {localError && (
        <div style={{
          backgroundColor: 'var(--danger-bg)',
          border: '1px solid var(--danger)',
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

      {infoMessage && (
        <div style={{
          backgroundColor: 'var(--success-bg)',
          border: '1px solid var(--success)',
          color: 'var(--success)',
          padding: '0.625rem 0.75rem',
          borderRadius: 'var(--radius)',
          fontSize: '0.825rem',
          marginBottom: '1rem',
          textAlign: 'left',
          wordBreak: 'break-all',
        }}>
          {infoMessage}
        </div>
      )}

      {!isForgot ? (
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
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.375rem' }}>
              <label style={{ fontSize: '0.875rem', fontWeight: 500 }}>
                密碼 (至少 8 個字元) <span style={{ color: 'var(--danger)' }}>*</span>
              </label>
              {!isRegister && (
                <button
                  type="button"
                  onClick={() => switchMode('forgot')}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: 'var(--primary)',
                    fontSize: '0.78rem',
                    cursor: 'pointer',
                    padding: 0,
                  }}
                >
                  忘記密碼？
                </button>
              )}
            </div>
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
      ) : forgotStep === 1 ? (
        <form onSubmit={handleRequestReset} style={{ textAlign: 'left' }}>
          <p style={{ fontSize: '0.825rem', color: 'var(--text-muted)', marginBottom: '1rem' }}>
            請輸入您註冊時使用的 Email，系統將產生一次性密碼重設驗證碼。
          </p>
          <div style={{ marginBottom: '1.25rem' }}>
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
          <button
            type="submit"
            className="primary"
            disabled={submitting}
            style={{ width: '100%', padding: '0.625rem', fontSize: '0.925rem' }}
          >
            {submitting ? '產生中...' : '取得重設驗證碼'}
          </button>
        </form>
      ) : (
        <form onSubmit={handleResetPassword} style={{ textAlign: 'left' }}>
          <div style={{ marginBottom: '0.85rem' }}>
            <label style={{ display: 'block', fontSize: '0.875rem', fontWeight: 500, marginBottom: '0.375rem' }}>
              重設驗證碼 <span style={{ color: 'var(--danger)' }}>*</span>
            </label>
            <input
              type="text"
              required
              placeholder="貼上重設驗證碼"
              value={resetToken}
              onChange={(e) => setResetToken(e.target.value)}
              style={{
                width: '100%',
                padding: '0.5rem 0.75rem',
                borderRadius: 'var(--radius)',
                border: '1px solid var(--border-color)',
                fontSize: '0.85rem',
                fontFamily: 'monospace',
                outline: 'none'
              }}
            />
          </div>
          <div style={{ marginBottom: '0.85rem' }}>
            <label style={{ display: 'block', fontSize: '0.875rem', fontWeight: 500, marginBottom: '0.375rem' }}>
              新密碼 (至少 8 個字元) <span style={{ color: 'var(--danger)' }}>*</span>
            </label>
            <input
              type="password"
              required
              placeholder="••••••••"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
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
              確認新密碼 <span style={{ color: 'var(--danger)' }}>*</span>
            </label>
            <input
              type="password"
              required
              placeholder="再次輸入新密碼"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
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
            {submitting ? '重設中...' : '確認重設密碼'}
          </button>
        </form>
      )}

      {embedded && (
        <p style={{ marginTop: '1rem', fontSize: '0.75rem', color: 'var(--text-muted)', textAlign: 'center' }}>
          採用 JWT Token 與資料庫級多租戶資料隔離，保障個人講義安全。
        </p>
      )}
    </div>
  );
}
