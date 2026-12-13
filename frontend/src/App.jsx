import React, { useState, useEffect, useCallback } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { apiFetch } from './utils/api';
import Layout from './components/Layout';
import AuthPanel from './components/AuthPanel';
import CourseSidebar from './components/CourseSidebar';
import DocumentUpload from './components/DocumentUpload';
import DocumentList from './components/DocumentList';
import SearchPanel from './components/SearchPanel';
import AiChatPanel from './components/AiChatPanel';
import StudyToolsPanel from './components/StudyToolsPanel';
import CheatSheetView from './components/CheatSheetView';
import NotebookWorkspace from './components/NotebookWorkspace';
import AiSettingsModal, { readStoredAiSettings } from './components/AiSettingsModal';
import UsagePanel from './components/UsagePanel';
import SharedCoursePage from './components/SharedCoursePage';

function MainDashboard() {
  const { user } = useAuth();
  const [activeView, setActiveView] = useState('workspace'); // 'workspace' | 'library' | 'study'
  const [leftSidebarOpen, setLeftSidebarOpen] = useState(() => (
    typeof window !== 'undefined' ? window.innerWidth > 1024 : true
  ));
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false);
  const [pendingVideoAction, setPendingVideoAction] = useState(null);
  const [hasCustomKey, setHasCustomKey] = useState(() => Boolean(readStoredAiSettings().apiKey));

  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [courses, setCourses] = useState([]);
  const [selectedCourseId, setSelectedCourseId] = useState('all');
  const [targetNotebookId, setTargetNotebookId] = useState(null);

  const loadCourses = useCallback(async () => {
    if (!user) {
      setCourses([]);
      return;
    }
    try {
      const res = await apiFetch('/api/courses');
      const json = await res.json();
      if (res.ok && json.success) {
        setCourses(json.data.items || []);
      }
    } catch (err) {
      console.error('Failed to load courses:', err);
    }
  }, [user]);

  useEffect(() => {
    loadCourses();
  }, [loadCourses]);

  function handleUploadSuccess() {
    setRefreshTrigger((prev) => prev + 1);
    loadCourses();
  }

  function handleCoursesChanged() {
    loadCourses();
    setRefreshTrigger((prev) => prev + 1);
  }

  const headerProps = {
    activeView,
    onChangeView: setActiveView,
    onOpenAiSettings: () => setAiSettingsOpen(true),
    hasCustomKey,
    onToggleLeftSidebar: () => setLeftSidebarOpen((prev) => !prev),
  };

  if (!user) {
    return (
      <Layout headerProps={headerProps}>
        <div className="card" style={{ maxWidth: '460px', margin: '2rem auto', padding: '2rem' }}>
          <div style={{ textAlign: 'center', marginBottom: '1.25rem' }}>
            <div style={{ fontSize: '2.5rem', marginBottom: '0.5rem' }}>🎓</div>
            <h2 style={{ fontSize: '1.3rem', fontWeight: 700, color: 'var(--primary)', marginBottom: '0.35rem' }}>
              AI 雲端講義知識庫
            </h2>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>
              登入或註冊以管理個人講義、體驗三欄式 AI 研讀工作區與互動測驗。
            </p>
          </div>
          <AuthPanel embedded />
        </div>
      </Layout>
    );
  }

  return (
    <Layout fullWidth={activeView === 'workspace' || activeView === 'cheatsheet' || activeView === 'study' || activeView === 'notebooks'} headerProps={headerProps}>
      {/* 手機版模式切換條 */}
      <div
        className="mobile-view-bar"
        style={{
          display: 'none',
          padding: '0.5rem 0.75rem',
          gap: '0.4rem',
          borderBottom: '1px solid var(--border-color)',
          backgroundColor: 'var(--surface-color)',
        }}
      >
        <button type="button" className={activeView === 'workspace' ? 'primary' : 'secondary'} onClick={() => setActiveView('workspace')} style={{ flex: 1, fontSize: '0.78rem', padding: '0.35rem' }}>
          💬 工作區
        </button>
        <button type="button" className={activeView === 'library' ? 'primary' : 'secondary'} onClick={() => setActiveView('library')} style={{ flex: 1, fontSize: '0.78rem', padding: '0.35rem' }}>
          📚 講義
        </button>
        <button type="button" className={activeView === 'study' ? 'primary' : 'secondary'} onClick={() => setActiveView('study')} style={{ flex: 1, fontSize: '0.78rem', padding: '0.35rem' }}>
          📝 筆記測驗
        </button>
        <button type="button" className={activeView === 'cheatsheet' ? 'primary' : 'secondary'} onClick={() => setActiveView('cheatsheet')} style={{ flex: 1, fontSize: '0.78rem', padding: '0.35rem' }}>
          📄 大抄
        </button>
        <button type="button" className={activeView === 'notebooks' ? 'primary' : 'secondary'} onClick={() => setActiveView('notebooks')} style={{ flex: 1, fontSize: '0.78rem', padding: '0.35rem' }}>
          ✍️ 筆記本
        </button>
      </div>

      {activeView === 'workspace' && (
        <AiChatPanel
          leftSidebarOpen={leftSidebarOpen}
          onOpenAiSettings={() => setAiSettingsOpen(true)}
          refreshTrigger={refreshTrigger}
          onDocumentsChanged={loadCourses}
          courses={courses}
          pendingVideoAction={pendingVideoAction}
          onClearPendingVideoAction={() => setPendingVideoAction(null)}
        />
      )}

      {activeView === 'library' && (
        <div style={{ maxWidth: '1000px', margin: '0 auto' }}>
          <UsagePanel refreshTrigger={refreshTrigger} />
          <CourseSidebar
            courses={courses}
            selectedCourseId={selectedCourseId}
            onSelectCourse={setSelectedCourseId}
            onCoursesChanged={handleCoursesChanged}
          />
          <DocumentUpload
            onUploadSuccess={handleUploadSuccess}
            courses={courses}
            selectedCourseId={selectedCourseId}
          />
          <DocumentList
            refreshTrigger={refreshTrigger}
            courses={courses}
            selectedCourseId={selectedCourseId}
            onDocumentsChanged={loadCourses}
            onWatchVideo={(doc) => {
              setPendingVideoAction({ type: 'watch', doc });
              setActiveView('workspace');
            }}
            onSummarizeVideo={(doc) => {
              setPendingVideoAction({ type: 'summarize', doc });
              setActiveView('workspace');
            }}
          />
          <div style={{ marginTop: '1.5rem' }}>
            <SearchPanel />
          </div>
        </div>
      )}

      {activeView === 'study' && (
        <StudyToolsPanel
          courses={courses}
          onDocumentsChanged={loadCourses}
          onOpenNotebook={(nbId) => {
            setTargetNotebookId(nbId);
            setActiveView('notebooks');
          }}
        />
      )}

      {activeView === 'cheatsheet' && (
        <CheatSheetView
          courses={courses}
          selectedCourseId={selectedCourseId === 'all' ? '' : selectedCourseId}
          onOpenNotebook={(nbId) => {
            setTargetNotebookId(nbId);
            setActiveView('notebooks');
          }}
        />
      )}

      {activeView === 'notebooks' && (
        <NotebookWorkspace courses={courses} initialNotebookId={targetNotebookId} />
      )}

      <AiSettingsModal
        isOpen={aiSettingsOpen}
        onClose={() => setAiSettingsOpen(false)}
        onSaved={(settings) => setHasCustomKey(Boolean(settings.apiKey))}
      />
    </Layout>
  );
}

// 公開唯讀分享頁：/share/<token>，不需要登入
function getShareToken() {
  if (typeof window === 'undefined') return null;
  const match = window.location.pathname.match(/^\/share\/([A-Za-z0-9_-]+)\/?$/);
  return match ? match[1] : null;
}

export default function App() {
  const shareToken = getShareToken();
  if (shareToken) {
    return (
      <ThemeProvider>
        <SharedCoursePage token={shareToken} />
      </ThemeProvider>
    );
  }
  return (
    <ThemeProvider>
      <AuthProvider>
        <MainDashboard />
      </AuthProvider>
    </ThemeProvider>
  );
}
