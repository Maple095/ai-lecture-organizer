import React from 'react';
import Header from './Header';

export default function Layout({
  children,
  fullWidth = false,
  headerProps = {},
}) {
  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      <Header {...headerProps} />
      {fullWidth ? (
        <main style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
          {children}
        </main>
      ) : (
        <>
          <main style={{ flex: 1, padding: '1.5rem 0' }}>
            <div className="container">
              {children}
            </div>
          </main>
          <footer style={{
            borderTop: '1px solid var(--border-color)',
            padding: '1rem 0',
            textAlign: 'center',
            fontSize: '0.8rem',
            color: 'var(--text-muted)',
            backgroundColor: 'var(--surface-color)',
          }}>
            <div className="container">
              AI Cloud Lecture Organizer &copy; 2026
            </div>
          </footer>
        </>
      )}
    </div>
  );
}
