import React, { createContext, useContext, useState, useEffect } from 'react';
import { apiFetch, setAuthToken } from '../utils/api';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // 頁面載入時自動確認既有 JWT Token 或 Session
  useEffect(() => {
    async function checkAuth() {
      try {
        setLoading(true);
        const res = await apiFetch('/api/auth/me');
        if (res.ok) {
          const json = await res.json();
          if (json.success) {
            setUser(json.data);
          } else {
            setAuthToken('');
            setUser(null);
          }
        } else {
          setAuthToken('');
          setUser(null);
        }
      } catch (err) {
        console.error('Failed to check auth state:', err);
        setUser(null);
      } finally {
        setLoading(false);
      }
    }

    checkAuth();
  }, []);

  // 登入並保存 JWT Token
  async function login(email, password) {
    setError(null);
    try {
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const json = await res.json();

      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || '登入失敗，請確認帳號密碼');
      }

      if (json.data?.token) {
        setAuthToken(json.data.token);
      }
      setUser(json.data);
      return json.data;
    } catch (err) {
      setError(err.message);
      throw err;
    }
  }

  // 註冊並保存 JWT Token
  async function register(email, password, displayName) {
    setError(null);
    try {
      const res = await apiFetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, displayName }),
      });
      const json = await res.json();

      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || '註冊失敗');
      }

      if (json.data?.token) {
        setAuthToken(json.data.token);
      }
      setUser(json.data);
      return json.data;
    } catch (err) {
      setError(err.message);
      throw err;
    }
  }

  // 登出並清除 JWT Token
  async function logout() {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch (err) {
      console.error('Logout error:', err);
    } finally {
      setAuthToken('');
      setUser(null);
    }
  }

  return (
    <AuthContext.Provider value={{ user, loading, error, login, register, logout, setError }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
