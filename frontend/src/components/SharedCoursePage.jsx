import React, { useEffect, useState } from 'react';

function formatSize(bytes) {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const INLINE_TYPES = /^(application\/pdf|image\/(png|jpeg|webp)|video\/|audio\/)/i;

/**
 * 公開唯讀分享頁（/share/:token），不需要登入
 */
export default function SharedCoursePage({ token }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [openDoc, setOpenDoc] = useState(null);
  const [chunks, setChunks] = useState([]);
  const [chunksLoading, setChunksLoading] = useState(false);

  useEffect(() => {
    fetch(`/api/public/shares/${encodeURIComponent(token)}`)
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.error?.message || '分享連結無效或已失效');
        setData(json.data);
        document.title = `${json.data.course.name}｜分享的講義`;
      })
      .catch((err) => setError(err.message));
  }, [token]);

  async function toggleDoc(doc) {
    if (openDoc === doc.id) {
      setOpenDoc(null);
      return;
    }
    setOpenDoc(doc.id);
    setChunks([]);
    setChunksLoading(true);
    try {
      const res = await fetch(`/api/public/shares/${encodeURIComponent(token)}/documents/${doc.id}/chunks`);
      const json = await res.json();
      setChunks(res.ok ? json.data.chunks : []);
    } finally {
      setChunksLoading(false);
    }
  }

  const fileUrl = (doc, disposition) =>
    `/api/public/shares/${encodeURIComponent(token)}/documents/${doc.id}/file?disposition=${disposition}`;

  return (
    <div style={{ maxWidth: '880px', margin: '0 auto', padding: '1.5rem 1rem' }}>
      {error && (
        <div className="card" style={{ textAlign: 'center', padding: '2rem' }}>
          <div style={{ fontSize: '2rem' }}>🔒</div>
          <h2 style={{ fontSize: '1.15rem' }}>{error}</h2>
          <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>連結可能已被分享者撤銷或已過期。</p>
          <a href="/">前往首頁</a>
        </div>
      )}

      {!data && !error && <div style={{ textAlign: 'center', color: 'var(--text-muted)' }}>載入中...</div>}

      {data && (
        <>
          <div className="card" style={{ borderTop: `4px solid ${data.course.color || 'var(--primary)'}` }}>
            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>📖 唯讀分享 · 由 {data.ownerName} 分享</div>
            <h1 style={{ fontSize: '1.4rem', margin: '0.3rem 0' }}>
              {data.course.name}{data.course.code ? `（${data.course.code}）` : ''}
            </h1>
            {data.course.description && <p style={{ fontSize: '0.9rem' }}>{data.course.description}</p>}
            <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
              共 {data.documents.length} 份講義
              {data.expiresAt && ` · 連結到期：${new Date(data.expiresAt).toLocaleDateString('zh-TW')}`}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', marginTop: '1rem' }}>
            {data.documents.length === 0 && (
              <div className="card" style={{ color: 'var(--text-muted)', textAlign: 'center' }}>這門課目前沒有講義。</div>
            )}
            {data.documents.map((doc) => (
              <div key={doc.id} className="card" style={{ padding: '0.85rem 1rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <div>
                    <div style={{ fontWeight: 600 }}>{doc.original_filename}</div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                      {formatSize(doc.file_size)}
                      {doc.page_count ? ` · ${doc.page_count} 頁` : ''}
                      {` · ${new Date(doc.created_at).toLocaleDateString('zh-TW')}`}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '0.4rem' }}>
                    <button type="button" className="secondary" onClick={() => toggleDoc(doc)}>
                      {openDoc === doc.id ? '收合內容' : '閱讀內容'}
                    </button>
                    {data.allowDownload && INLINE_TYPES.test(doc.mime_type || '') && (
                      <a className="secondary" href={fileUrl(doc, 'inline')} target="_blank" rel="noreferrer" style={{ fontSize: '0.85rem', alignSelf: 'center' }}>
                        開啟原檔
                      </a>
                    )}
                    {data.allowDownload && (
                      <a href={fileUrl(doc, 'attachment')} style={{ fontSize: '0.85rem', alignSelf: 'center' }}>下載</a>
                    )}
                  </div>
                </div>

                {openDoc === doc.id && (
                  <div style={{ marginTop: '0.75rem', borderTop: '1px solid var(--border-color)', paddingTop: '0.75rem' }}>
                    {chunksLoading && <div style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>載入中...</div>}
                    {!chunksLoading && chunks.length === 0 && (
                      <div style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>這份講義還沒有可閱讀的文字內容。</div>
                    )}
                    {chunks.map((c) => (
                      <p key={c.chunk_index} style={{ fontSize: '0.88rem', lineHeight: 1.7, whiteSpace: 'pre-wrap', margin: '0 0 0.75rem' }}>
                        {c.page_number ? <span style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>〔第 {c.page_number} 頁〕</span> : null}
                        {c.content}
                      </p>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
