import React, { useState } from 'react';
import { apiFetch } from '../utils/api';
import ShareCourseModal from './ShareCourseModal';

const PRESET_COLORS = [
  '#2563eb',
  '#10b981',
  '#7c3aed',
  '#f59e0b',
  '#ef4444',
  '#06b6d4',
];

export default function CourseSidebar({
  courses,
  selectedCourseId,
  onSelectCourse,
  onCoursesChanged,
}) {
  const [showForm, setShowForm] = useState(false);
  const [editingCourse, setEditingCourse] = useState(null);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [color, setColor] = useState('#2563eb');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [sharingCourse, setSharingCourse] = useState(null);

  function openCreateForm() {
    setEditingCourse(null);
    setName('');
    setCode('');
    setColor('#2563eb');
    setError('');
    setShowForm(true);
  }

  function openEditForm(course, e) {
    e.stopPropagation();
    setEditingCourse(course);
    setName(course.name || '');
    setCode(course.code || '');
    setColor(course.color || '#2563eb');
    setError('');
    setShowForm(true);
  }

  async function handleSaveCourse(e) {
    e.preventDefault();
    if (!name.trim()) {
      setError('請輸入課程名稱');
      return;
    }

    try {
      setSubmitting(true);
      setError('');
      const isEdit = Boolean(editingCourse);
      const url = isEdit ? `/api/courses/${editingCourse.id}` : '/api/courses';
      const method = isEdit ? 'PATCH' : 'POST';

      const res = await apiFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          code: code.trim() || null,
          color,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || '儲存課程失敗');
      }

      setShowForm(false);
      setEditingCourse(null);
      if (onCoursesChanged) onCoursesChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteCourse(course, e) {
    e.stopPropagation();
    if (!window.confirm(`確定要刪除課程「${course.name}」嗎？此課程底下的講義將移至「未分類」，不會被刪除。`)) {
      return;
    }

    try {
      const res = await apiFetch(`/api/courses/${course.id}`, { method: 'DELETE' });
      const json = await res.json();
      if (!res.ok || !json.success) {
        alert(json.error?.message || '刪除課程失敗');
        return;
      }

      if (selectedCourseId === course.id) {
        onSelectCourse('all');
      }
      if (onCoursesChanged) onCoursesChanged();
    } catch (err) {
      alert(`刪除失敗: ${err.message}`);
    }
  }

  const itemStyle = (isActive) => ({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '0.5rem',
    padding: '0.5rem 0.75rem',
    borderRadius: '6px',
    cursor: 'pointer',
    fontSize: '0.85rem',
    fontWeight: isActive ? 600 : 500,
    backgroundColor: isActive ? 'var(--primary-light)' : 'transparent',
    color: isActive ? 'var(--primary)' : 'var(--text-main)',
    border: isActive ? '1px solid var(--primary-border)' : '1px solid var(--border-color)',
  });

  return (
    <div className="card" style={{ marginBottom: '1.25rem', padding: '1rem 1.25rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
        <h3 style={{ fontSize: '1rem', fontWeight: 600, color: 'var(--primary)', margin: 0 }}>
          📂 課程資料夾分類
        </h3>
        <button
          type="button"
          className="secondary"
          onClick={() => (showForm ? setShowForm(false) : openCreateForm())}
          style={{ fontSize: '0.78rem', padding: '0.3rem 0.65rem' }}
        >
          {showForm ? '取消' : '+ 新增課程'}
        </button>
      </div>

      {showForm && (
        <form
          onSubmit={handleSaveCourse}
          style={{
            backgroundColor: 'var(--surface-muted)',
            border: '1px solid var(--border-color)',
            borderRadius: 'var(--radius)',
            padding: '0.85rem',
            marginBottom: '0.85rem',
          }}
        >
          {error && (
            <div style={{ color: 'var(--danger)', fontSize: '0.8rem', marginBottom: '0.5rem' }}>
              {error}
            </div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '0.5rem', marginBottom: '0.6rem' }}>
            <input
              type="text"
              placeholder="課程名稱（例如：線性代數）"
              value={name}
              onChange={(e) => setName(e.target.value)}
              style={{
                padding: '0.45rem 0.65rem',
                borderRadius: '6px',
                border: '1px solid var(--border-color)',
                fontSize: '0.85rem',
              }}
            />
            <input
              type="text"
              placeholder="課號（選填，如 MATH101）"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              style={{
                padding: '0.45rem 0.65rem',
                borderRadius: '6px',
                border: '1px solid var(--border-color)',
                fontSize: '0.85rem',
              }}
            />
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
              <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>代表色：</span>
              {PRESET_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setColor(c)}
                  aria-label={`選擇顏色 ${c}`}
                  style={{
                    width: '20px',
                    height: '20px',
                    borderRadius: '50%',
                    backgroundColor: c,
                    border: color === c ? '2px solid var(--text-main)' : '2px solid var(--surface-color)',
                    boxShadow: '0 0 0 1px var(--border-color)',
                    padding: 0,
                    cursor: 'pointer',
                  }}
                />
              ))}
            </div>
            <button
              type="submit"
              className="primary"
              disabled={submitting}
              style={{ fontSize: '0.8rem', padding: '0.35rem 0.85rem' }}
            >
              {submitting ? '儲存中...' : editingCourse ? '更新課程' : '建立課程'}
            </button>
          </div>
        </form>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
        <div
          onClick={() => onSelectCourse('all')}
          style={itemStyle(selectedCourseId === 'all')}
        >
          <span>📚 全部講義</span>
        </div>

        <div
          onClick={() => onSelectCourse('uncategorized')}
          style={itemStyle(selectedCourseId === 'uncategorized')}
        >
          <span>📥 未分類</span>
        </div>

        {courses.map((course) => (
          <div
            key={course.id}
            onClick={() => onSelectCourse(course.id)}
            style={itemStyle(selectedCourseId === course.id)}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
              <span
                style={{
                  width: '9px',
                  height: '9px',
                  borderRadius: '50%',
                  backgroundColor: course.color || '#2563eb',
                  display: 'inline-block',
                }}
              />
              <span>
                {course.name}
                {course.code ? ` (${course.code})` : ''}
              </span>
              <span style={{
                fontSize: '0.72rem',
                backgroundColor: 'var(--surface-muted)',
                color: 'var(--text-main)',
                border: '1px solid var(--border-color)',
                padding: '0.05rem 0.4rem',
                borderRadius: '9999px',
              }}>
                {course.document_count ?? 0}
              </span>
            </div>

            <div style={{ display: 'inline-flex', gap: '0.2rem', marginLeft: '0.25rem' }}>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); setSharingCourse(course); }}
                title="分享課程（唯讀連結）"
                aria-label={`分享課程 ${course.name}`}
                style={{
                  background: 'none',
                  border: 'none',
                  fontSize: '0.75rem',
                  cursor: 'pointer',
                  padding: '0.1rem 0.25rem',
                  color: 'var(--text-muted)',
                }}
              >
                🔗
              </button>
              <button
                type="button"
                onClick={(e) => openEditForm(course, e)}
                title="編輯課程"
                style={{
                  background: 'none',
                  border: 'none',
                  fontSize: '0.75rem',
                  cursor: 'pointer',
                  padding: '0.1rem 0.25rem',
                  color: 'var(--text-muted)',
                }}
              >
                ✏️
              </button>
              <button
                type="button"
                onClick={(e) => handleDeleteCourse(course, e)}
                title="刪除課程"
                style={{
                  background: 'none',
                  border: 'none',
                  fontSize: '0.75rem',
                  cursor: 'pointer',
                  padding: '0.1rem 0.25rem',
                  color: 'var(--danger)',
                }}
              >
                🗑️
              </button>
            </div>
          </div>
        ))}
      </div>
      {sharingCourse && (
        <ShareCourseModal course={sharingCourse} onClose={() => setSharingCourse(null)} />
      )}
    </div>
  );
}
