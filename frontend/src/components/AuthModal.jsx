import React from 'react';
import AuthPanel from './AuthPanel';

export default function AuthModal({ isOpen, onClose }) {
  if (!isOpen) return null;

  return (
    <div style={{
      position: 'fixed',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: 'rgba(15, 23, 42, 0.6)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 1000,
      backdropFilter: 'blur(2px)'
    }}>
      <div className="card" style={{
        width: '100%',
        maxWidth: '420px',
        margin: '1rem',
        boxShadow: 'var(--shadow-md)',
        animation: 'fadeIn 0.2s ease-in-out'
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
          <h2 style={{ fontSize: '1.15rem', fontWeight: 700, color: 'var(--primary)' }}>
            會員帳號認證
          </h2>
          <button
            onClick={onClose}
            style={{
              background: 'transparent',
              border: 'none',
              fontSize: '1.25rem',
              color: 'var(--text-muted)',
              cursor: 'pointer'
            }}
          >
            &times;
          </button>
        </div>

        <AuthPanel onSuccess={onClose} />
      </div>
    </div>
  );
}
