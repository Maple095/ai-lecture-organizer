import React, { useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import AuthModal from './AuthModal';

export default function Header({
  activeView = 'workspace',
  onChangeView,
  onOpenAiSettings,
  hasCustomKey = false,
  onToggleLeftSidebar,
}) {
  const { user, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [modalOpen, setModalOpen] = useState(false);

  const navPillStyle = (active) => ({
    padding: '0.35rem 0.7rem',
    borderRadius: '8px',
    fontSize: '0.82rem',
    fontWeight: active ? 600 : 500,
    backgroundColor: active ? 'var(--primary-light)' : 'transparent',
    color: active ? 'var(--primary)' : 'var(--text-muted)',
    border: active ? '1px solid var(--primary-border)' : '1px solid transparent',
  });

  return (
    <>
      <header style={{
        backgroundColor: 'var(--surface-color)',
        borderBottom: '1px solid var(--border-color)',
        height: '61px',
        padding: '0 1rem',
        position: 'sticky',
        top: 0,
        zIndex: 50,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '0.75rem',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', minWidth: 0 }}>
          {user && activeView === 'workspace' && onToggleLeftSidebar && (
            <button
              type="button"
              className="secondary"
              onClick={onToggleLeftSidebar}
              title="展開/收合講義與對話側邊欄"
              style={{ padding: '0.35rem 0.55rem', fontSize: '0.9rem' }}
            >
              ☰
            </button>
          )}

          <div style={{
            width: '32px',
            height: '32px',
            borderRadius: '8px',
            backgroundColor: 'var(--primary)',
            color: theme === 'dark' ? '#0f172a' : '#ffffff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontWeight: 800,
            fontSize: '0.95rem',
            flexShrink: 0,
          }}>
            AI
          </div>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: '0.98rem', fontWeight: 700, color: 'var(--text-main)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              AI 雲端講義知識庫
            </div>
          </div>

          {user && onChangeView && (
            <div className="hide-on-mobile" style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', marginLeft: '0.75rem' }}>
              <button type="button" onClick={() => onChangeView('workspace')} style={navPillStyle(activeView === 'workspace')}>
                💬 學術工作區
              </button>
              <button type="button" onClick={() => onChangeView('library')} style={navPillStyle(activeView === 'library')}>
                📚 講義管理與檢索
              </button>
              <button type="button" onClick={() => onChangeView('study')} style={navPillStyle(activeView === 'study')}>
                📝 筆記與測驗
              </button>
              <button type="button" onClick={() => onChangeView('cheatsheet')} style={navPillStyle(activeView === 'cheatsheet')}>
                📄 考前大抄
              </button>
              <button type="button" onClick={() => onChangeView('notebooks')} style={navPillStyle(activeView === 'notebooks')}>
                ✍️ 手寫筆記本
              </button>
            </div>
          )}
        </div>

        <nav style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexShrink: 0 }}>
          {user && onOpenAiSettings && (
            <button
              type="button"
              className="secondary"
              onClick={onOpenAiSettings}
              style={{ fontSize: '0.78rem', padding: '0.35rem 0.65rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}
              title="設定 AI API Key 與切換平台預設"
            >
              <span>⚙️</span>
              <span className="hide-on-mobile">AI 設定</span>
              <span style={{
                width: '8px',
                height: '8px',
                borderRadius: '50%',
                backgroundColor: hasCustomKey ? 'var(--success)' : 'var(--text-muted)',
                display: 'inline-block',
              }} />
            </button>
          )}

          <button
            type="button"
            className="secondary"
            onClick={toggleTheme}
            title={theme === 'dark' ? '切換為淺色模式' : '切換為深色模式'}
            style={{ fontSize: '0.85rem', padding: '0.35rem 0.6rem' }}
          >
            {theme === 'dark' ? '☀️' : '🌙'}
          </button>

          {user ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
              <span
                className="hide-on-mobile"
                style={{
                  fontSize: '0.8rem',
                  fontWeight: 600,
                  color: 'var(--primary)',
                  backgroundColor: 'var(--primary-light)',
                  padding: '0.3rem 0.6rem',
                  borderRadius: '9999px',
                }}
              >
                {user.displayName || user.email}
              </span>
              <button className="secondary" onClick={logout} style={{ fontSize: '0.78rem', padding: '0.35rem 0.65rem' }}>
                登出
              </button>
            </div>
          ) : (
            <button className="primary" onClick={() => setModalOpen(true)} style={{ fontSize: '0.82rem', padding: '0.4rem 0.85rem' }}>
              登入 / 註冊
            </button>
          )}
        </nav>
      </header>

      <AuthModal isOpen={modalOpen} onClose={() => setModalOpen(false)} />
    </>
  );
}
