import React, { useState, useRef, useEffect, useCallback } from 'react';
import MarkdownRenderer from './MarkdownRenderer';
import InteractiveQuizCard from './InteractiveQuizCard';
import InteractiveFlashcard from './InteractiveFlashcard';
import RightPreviewDrawer, { formatSourceSnippet } from './RightPreviewDrawer';
import { ImportToNotebookModal } from './NotebookWorkspace';
import { readStoredAiSettings } from './AiSettingsModal';
import { extractCitedSentence } from '../utils/citationEvidence';
import { apiFetch, isVideoDocument } from '../utils/api';

const QUICK_PROMPTS = [
  { icon: '📝', label: '條列本章核心重點', prompt: '請條列整理目前講義的核心重點與主要脈絡。', mode: 'ask' },
  { icon: '❓', label: '生成 5 題隨堂選擇題', prompt: '請根據講義內容出 5 題隨堂選擇題測驗我。', mode: 'quiz' },
  { icon: '💡', label: '整理專有名詞對照表', prompt: '請整理講義中出現的重要專有名詞與定義對照表（使用 Markdown 表格）。', mode: 'ask' },
  { icon: '🔍', label: '跨講義觀念比較', prompt: '請比較不同講義或章節中的相關觀念異同之處。', mode: 'ask' },
];

function getFileIcon(ext) {
  const e = (ext || '').toLowerCase();
  if (e === '.pdf') return '📄';
  if (e === '.docx') return '📝';
  if (e === '.pptx') return '📊';
  if (e === '.xlsx' || e === '.csv') return '📈';
  if (['.png', '.jpg', '.jpeg', '.webp'].includes(e)) return '🖼️';
  return '📃';
}

function getDocStatusBadge(doc) {
  if (doc.status === 'completed') {
    return { text: doc.ocr_used ? 'OCR 完成' : '已完成', bg: 'var(--success-bg)', color: 'var(--success)' };
  }
  if (doc.status === 'processing' || doc.status === 'pending') {
    const label = doc.processing_progress > 0 ? `OCR 處理中 ${doc.processing_progress}%` : '解析 / OCR 中';
    return { text: label, bg: 'var(--warning-bg)', color: 'var(--warning)' };
  }
  if (doc.status === 'failed') {
    return { text: '解析失敗', bg: 'var(--danger-bg)', color: 'var(--danger)' };
  }
  return { text: doc.status || '待處理', bg: 'var(--surface-muted)', color: 'var(--text-muted)' };
}

export default function AiChatPanel({
  leftSidebarOpen = true,
  onOpenAiSettings,
  refreshTrigger = 0,
  onDocumentsChanged,
  courses = [],
  pendingVideoAction = null,
  onClearPendingVideoAction,
}) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);

  // 對話歷史 Session 狀態
  const [sessions, setSessions] = useState([]);
  const [activeSessionId, setActiveSessionId] = useState(null);
  const [messages, setMessages] = useState([]);

  // 左側講義庫與檢索範圍勾選狀態
  const [documents, setDocuments] = useState([]);
  const [checkedDocIds, setCheckedDocIds] = useState([]);
  const [scopeMode, setScopeMode] = useState('all'); // 'all' | 'selected'

  // 左側快速上傳進度狀態
  const [uploadStage, setUploadStage] = useState(''); // '' | 'uploading' | 'processing' | 'done' | 'error'
  const [uploadMsg, setUploadMsg] = useState('');
  const fileInputRef = useRef(null);

  // 右側預覽抽屜、複製與存為筆記狀態
  const [previewState, setPreviewState] = useState(null);
  const [copiedIdx, setCopiedIdx] = useState(null);
  const [savedNoteIdx, setSavedNoteIdx] = useState(null);
  const [importContent, setImportContent] = useState('');

  const abortControllerRef = useRef(null);
  const chatBottomRef = useRef(null);

  const loadDocuments = useCallback(async () => {
    try {
      const res = await apiFetch('/api/documents?page=1&limit=100');
      if (res.ok) {
        const json = await res.json();
        if (json.success) setDocuments(json.data?.items || []);
      }
    } catch {
      // ignore load errors
    }
  }, []);

  const loadSessions = useCallback(async () => {
    try {
      const res = await apiFetch('/api/chat/sessions');
      if (res.ok) {
        const json = await res.json();
        if (json.success && Array.isArray(json.data)) {
          setSessions(json.data);
        }
      }
    } catch {
      // ignore load errors
    }
  }, []);

  useEffect(() => {
    loadDocuments();
    loadSessions();
  }, [loadDocuments, loadSessions, refreshTrigger]);

  // 有講義處理中時靜默輪詢更新 OCR 進度
  const hasProcessingDoc = documents.some((d) => d.status === 'pending' || d.status === 'processing');
  useEffect(() => {
    if (!hasProcessingDoc) return undefined;
    const timer = setInterval(loadDocuments, 2500);
    return () => clearInterval(timer);
  }, [hasProcessingDoc, loadDocuments]);

  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading]);

  function toggleDocCheck(docId, e) {
    e.stopPropagation();
    setCheckedDocIds((prev) => {
      const next = prev.includes(docId) ? prev.filter((id) => id !== docId) : [...prev, docId];
      if (next.length > 0) setScopeMode('selected');
      if (next.length === 0) setScopeMode('all');
      return next;
    });
  }

  async function handleQuickUpload(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const lowerName = file.name.toLowerCase();
    const isMedia = ['.mp4', '.webm', '.mp3', '.m4a'].some((ext) => lowerName.endsWith(ext));
    const maxBytes = isMedia ? 500 * 1024 * 1024 : 10 * 1024 * 1024;
    if (file.size > maxBytes) {
      setUploadStage('error');
      setUploadMsg(isMedia ? '影片／音訊檔案大小不可超過 500MB' : '檔案大小不可超過 10MB');
      e.target.value = '';
      return;
    }

    try {
      setUploadStage('uploading');
      setUploadMsg(
        isMedia && file.size > 25 * 1024 * 1024
          ? '正在上傳並抽取教學影片音軌進行 AI 轉錄，長影片約需 1～2 分鐘，請勿關閉視窗'
          : `正在上傳「${file.name}」...`
      );

      const formData = new FormData();
      formData.append('file', file);
      const ai = readStoredAiSettings();
      const uploadHeaders = {};
      if (ai?.apiKey && (ai.apiKey.startsWith('gsk_') || (ai.baseUrl || '').includes('groq.com'))) {
        uploadHeaders['x-groq-api-key'] = ai.apiKey;
      }
      const res = await apiFetch('/api/documents/upload', {
        method: 'POST',
        headers: uploadHeaders,
        body: formData,
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || '上傳失敗');
      }

      setUploadStage('processing');
      setUploadMsg(
        isMedia && file.size > 25 * 1024 * 1024
          ? '正在上傳並抽取教學影片音軌進行 AI 轉錄，長影片約需 1～2 分鐘，請勿關閉視窗'
          : '文字擷取 / OCR 辨識中...'
      );
      await loadDocuments();
      if (onDocumentsChanged) onDocumentsChanged();

      const docId = json.data?.id;
      if (docId) {
        let attempts = 0;
        const timer = setInterval(async () => {
          attempts += 1;
          try {
            const sr = await apiFetch(`/api/documents/${docId}`);
            if (sr.ok) {
              const sj = await sr.json();
              if (sj.data?.status === 'completed') {
                clearInterval(timer);
                setUploadStage('done');
                setUploadMsg(`「${file.name}」已完成解析`);
                loadDocuments();
                setTimeout(() => setUploadStage(''), 4000);
              } else if (sj.data?.status === 'failed') {
                clearInterval(timer);
                setUploadStage('error');
                setUploadMsg(`解析失敗：${sj.data?.error_message || '未知錯誤'}`);
              }
            }
          } catch {
            // ignore poll error
          }
          if (attempts >= 20) clearInterval(timer);
        }, 1500);
      }
    } catch (err) {
      setUploadStage('error');
      setUploadMsg(err.message);
    } finally {
      e.target.value = '';
    }
  }

  async function handleDeleteDoc(doc, e) {
    e.stopPropagation();
    if (!window.confirm(`確定要刪除講義「${doc.original_filename}」嗎？`)) return;
    try {
      const res = await apiFetch(`/api/documents/${doc.id}`, { method: 'DELETE' });
      if (res.ok) {
        setDocuments((prev) => prev.filter((d) => d.id !== doc.id));
        setCheckedDocIds((prev) => prev.filter((id) => id !== doc.id));
        if (previewState?.documentId === doc.id) setPreviewState(null);
        if (onDocumentsChanged) onDocumentsChanged();
      }
    } catch {
      // ignore error
    }
  }

  function handleNewChat() {
    setActiveSessionId(null);
    setMessages([]);
  }

  async function handleSelectSession(sessionId) {
    try {
      const res = await apiFetch(`/api/chat/sessions/${sessionId}/messages`);
      const json = await res.json();
      if (!res.ok || !json.success) return;

      setActiveSessionId(sessionId);
      const loaded = (json.data || []).map((m) => ({
        role: m.role,
        content: m.content,
        citations: Array.isArray(m.source_chunks) ? m.source_chunks : [],
        hasSufficientContext: true,
        timestamp: new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      }));
      setMessages(loaded);
    } catch {
      // ignore error
    }
  }

  async function handleDeleteSession(sessionId, e) {
    e.stopPropagation();
    try {
      const res = await apiFetch(`/api/chat/sessions/${sessionId}`, { method: 'DELETE' });
      if (res.ok) {
        setSessions((prev) => prev.filter((s) => s.id !== sessionId));
        if (activeSessionId === sessionId) handleNewChat();
      }
    } catch {
      // ignore error
    }
  }

  function handleStopGeneration() {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setLoading(false);
  }

  async function handleSaveToNote(msg, idx) {
    const prevUserMsg = [...messages].slice(0, idx).reverse().find((m) => m.role === 'user');
    const defaultTitle = (prevUserMsg?.content || 'AI 問答精選筆記').slice(0, 60);
    const title = window.prompt('請確認存入筆記庫的標題：', defaultTitle);
    if (title === null) return;

    try {
      const res = await apiFetch('/api/chat/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title.trim() || defaultTitle,
          content: msg.content,
          documentId: checkedDocIds.length === 1 ? checkedDocIds[0] : null,
          sources: Array.isArray(msg.citations) ? msg.citations : [],
        }),
      });
      const json = await res.json();
      if (res.ok && json.success) {
        setSavedNoteIdx(idx);
        setTimeout(() => setSavedNoteIdx((prev) => (prev === idx ? null : prev)), 2500);
      } else {
        alert(json.error?.message || '存入筆記失敗');
      }
    } catch (err) {
      alert(`存入筆記失敗：${err.message}`);
    }
  }

  async function handleSend(customText, mode = 'ask') {
    const trimmedQ = (customText ?? question).trim();
    if (!trimmedQ || loading) return;

    const userMsg = {
      role: 'user',
      content: trimmedQ,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    setMessages((prev) => [...prev, userMsg]);
    if (!customText) setQuestion('');
    setLoading(true);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const aiSettings = readStoredAiSettings();
      const basePayload = {};

      if (scopeMode === 'selected' && checkedDocIds.length > 0) {
        basePayload.documentIds = checkedDocIds;
        if (checkedDocIds.length === 1) {
          basePayload.documentId = checkedDocIds[0];
        }
      }

      if (aiSettings.apiKey) {
        basePayload.apiKey = aiSettings.apiKey;
        if (aiSettings.baseUrl) basePayload.baseUrl = aiSettings.baseUrl;
        if (aiSettings.model) basePayload.model = aiSettings.model.trim();
      }

      if (mode === 'quiz') {
        const res = await apiFetch('/api/chat/quiz', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(basePayload),
          signal: controller.signal,
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          const err = new Error(data.error?.message || `請求失敗 (HTTP ${res.status})`);
          err.status = res.status;
          throw err;
        }
        setMessages((prev) => [
          ...prev,
          {
            role: 'assistant',
            content: '已根據您的講義產生 5 題互動式隨堂測驗，請直接點選選項作答：',
            quizQuestions: data.data.questions || [],
            citations: data.data.citations || [],
            model: data.data.model,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          },
        ]);
        return;
      }

      if (mode === 'flashcards') {
        const res = await apiFetch('/api/chat/flashcards', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...basePayload, count: 8 }),
          signal: controller.signal,
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          const err = new Error(data.error?.message || `生成記憶卡失敗 (HTTP ${res.status})`);
          err.status = res.status;
          throw err;
        }
        setMessages((prev) => [
          ...prev,
          {
            role: 'assistant',
            content: `已為您生成 ${(data.data.flashcards || []).length} 張互動式翻面記憶卡，點擊卡片或按空白鍵即可翻面：`,
            flashcards: data.data.flashcards || [],
            citations: data.data.citations || [],
            model: data.data.model,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          },
        ]);
        return;
      }

      // SSE 串流問答模式 (POST /api/chat/ask/stream)
      const streamMsgId = `stream-${Date.now()}`;
      setMessages((prev) => [
        ...prev,
        {
          _localId: streamMsgId,
          role: 'assistant',
          content: '',
          citations: [],
          hasSufficientContext: true,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        },
      ]);

      const res = await apiFetch('/api/chat/ask/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: trimmedQ,
          sessionId: activeSessionId,
          ...basePayload,
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        const err = new Error(errJson.error?.message || `串流請求失敗 (HTTP ${res.status})`);
        err.status = res.status;
        throw err;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      const updateStreamMsg = (updater) => {
        setMessages((prev) => prev.map((m) => (m._localId === streamMsgId ? updater(m) : m)));
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const blocks = buffer.split('\n\n');
        buffer = blocks.pop() || '';

        for (const block of blocks) {
          const lines = block.split('\n');
          let eventName = 'message';
          let dataStr = '';
          for (const line of lines) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
          }
          if (!dataStr) continue;
          let payload;
          try {
            payload = JSON.parse(dataStr);
          } catch {
            continue;
          }

          if (eventName === 'sources') {
            updateStreamMsg((m) => ({
              ...m,
              citations: payload.citations || [],
              hasSufficientContext: payload.hasSufficientContext,
            }));
          } else if (eventName === 'chunk') {
            updateStreamMsg((m) => ({
              ...m,
              content: m.content + (payload.text || ''),
            }));
          } else if (eventName === 'done') {
            if (payload.sessionId && !activeSessionId) {
              setActiveSessionId(payload.sessionId);
            }
            if (payload.model) {
              updateStreamMsg((m) => ({ ...m, model: payload.model }));
            }
            loadSessions();
          } else if (eventName === 'error') {
            const streamErr = new Error(payload.message || '串流生成發生錯誤');
            throw streamErr;
          }
        }
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        // 使用者主動停止生成：保留已生成的段落並加上標記
        setMessages((prev) => prev.map((m, i) => (
          i === prev.length - 1 && m.role === 'assistant' && !m.content
            ? { ...m, content: '（已停止生成）' }
            : m
        )));
        return;
      }
      const msgText = err.message || '';
      const isTransient = err.status === 503 || err.status === 429 || /503|429|rate|quota|overloaded|busy/i.test(msgText);
      setMessages((prev) => {
        const cleaned = prev.filter((m) => !(m._localId && !m.content));
        return [
          ...cleaned,
          {
            role: 'assistant',
            content: isTransient
              ? `目前 AI 模型伺服器較忙碌或達到暫時性速率限制（${msgText}），您可以點擊下方按鈕直接重新發送。`
              : `回應失敗：${msgText}`,
            isError: true,
            retryPrompt: trimmedQ,
            retryMode: mode,
            citations: [],
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          },
        ];
      });
    } finally {
      abortControllerRef.current = null;
      setLoading(false);
    }
  }

  function handleCopyMarkdown(text, idx) {
    if (!text) return;
    navigator.clipboard?.writeText(text).then(() => {
      setCopiedIdx(idx);
      setTimeout(() => setCopiedIdx(null), 1800);
    }).catch(() => {});
  }

  function openCitationInDrawer(citation, highlightQuery = '', allMessageCitations = [], contextText = '', nth = 0) {
    if (!citation) return;
    const resolvedDocId = citation.documentId || citation.document_id;
    if (!resolvedDocId) return;
    const matchedDoc = documents.find((d) => d.id === resolvedDocId);
    const resolvedTitle =
      citation.filename ||
      citation.documentTitle ||
      citation.document_title ||
      citation.title ||
      matchedDoc?.original_filename ||
      '講義原文預覽';
    const resolvedPage = Math.max(
      1,
      Number(
        citation.pageNumber ||
          citation.page_number ||
          citation.sourceLocation?.pageNumber ||
          citation.sourceLocation?.slideNumber ||
          1
      ) || 1
    );
    const resolvedQuote = citation.sourceQuote || citation.content || citation.snippet || '';

    const citedPagesMap = new Map();
    if (Array.isArray(allMessageCitations)) {
      for (const c of allMessageCitations) {
        const cDocId = c?.documentId || c?.document_id;
        const cPage = Number(c?.pageNumber || c?.page_number || c?.sourceLocation?.pageNumber || 0);
        if (cDocId === resolvedDocId && Number.isFinite(cPage) && cPage > 0) {
          if (!citedPagesMap.has(cPage)) {
            citedPagesMap.set(cPage, {
              pageNumber: cPage,
              snippet: c.sourceQuote || c.content || c.snippet || '',
            });
          }
        }
      }
    }
    const citedPages = Array.from(citedPagesMap.values()).sort((a, b) => a.pageNumber - b.pageNumber);

    setPreviewState({
      documentId: resolvedDocId,
      documentTitle: resolvedTitle,
      filename: resolvedTitle,
      fileExtension: citation.fileExtension || matchedDoc?.file_extension || '',
      pageNumber: resolvedPage,
      sourceQuote: resolvedQuote,
      snippet: resolvedQuote,
      sourceLocation: citation.sourceLocation,
      mimeType: matchedDoc?.mime_type || '',
      startSeconds: citation.sourceLocation?.startSeconds ?? 0,
      highlightQuery: highlightQuery || '',
      // AI 回答中標註這個來源的那一句話，預覽面板據此精確標亮原文
      answerSentence: contextText ? extractCitedSentence(contextText, citation.citationIndex, nth) : '',
      citationIndex: citation.citationIndex,
      citedPages,
    });
  }

  function handleTimestampJump(msg, seconds) {
    const videoCitation = (msg?.citations || []).find((c) => {
      const doc = documents.find((d) => d.id === c.documentId);
      return isVideoDocument({
        file_extension: c.fileExtension || doc?.file_extension,
        mime_type: doc?.mime_type,
      });
    });

    const targetDoc = videoCitation
      ? documents.find((d) => d.id === videoCitation.documentId)
      : (previewState && isVideoDocument({
        file_extension: previewState.fileExtension,
        mime_type: previewState.mimeType,
      }) ? documents.find((d) => d.id === previewState.documentId) : null)
      || documents.find((d) => isVideoDocument(d));

    const docId = videoCitation?.documentId || targetDoc?.id || previewState?.documentId;
    if (!docId) return;

    setPreviewState({
      documentId: docId,
      filename: videoCitation?.filename || targetDoc?.original_filename || previewState?.filename,
      fileExtension: videoCitation?.fileExtension || targetDoc?.file_extension || previewState?.fileExtension,
      mimeType: targetDoc?.mime_type || previewState?.mimeType,
      sourceLocation: videoCitation?.sourceLocation || previewState?.sourceLocation,
      startSeconds: seconds,
      seekToken: Date.now(),
    });
  }

  function handleSummarizeVideo(doc, e) {
    if (e) e.stopPropagation();
    setCheckedDocIds([doc.id]);
    setScopeMode('selected');
    handleSend(`請為影片「${doc.original_filename}」整理詳細重點摘要，並務必附上對應的時間戳記（格式如 [03:25]）。`, 'ask');
  }

  useEffect(() => {
    if (!pendingVideoAction) return;
    const { type, doc } = pendingVideoAction;
    if (type === 'watch' && doc) {
      setPreviewState({
        documentId: doc.id,
        filename: doc.original_filename,
        fileExtension: doc.file_extension,
        mimeType: doc.mime_type,
        startSeconds: 0,
      });
    } else if (type === 'summarize' && doc) {
      handleSummarizeVideo(doc);
    }
    if (onClearPendingVideoAction) onClearPendingVideoAction();
  }, [pendingVideoAction]);

  function handleInlineCitationClick(msgCitations, citationNumber, highlightQuery = '', contextText = '', nth = 0) {
    if (!Array.isArray(msgCitations) || msgCitations.length === 0) return;
    const found = msgCitations.find((c) => c.citationIndex === citationNumber) || msgCitations[citationNumber - 1];
    if (found) openCitationInDrawer(found, highlightQuery, msgCitations, contextText, nth);
  }

  return (
    <div className="workspace-shell">
      {/* 左側邊欄：上半部講義庫 + 下半部歷史對話 */}
      {leftSidebarOpen && (
        <aside className="workspace-left">
          {/* 上半部：已上傳講義庫 */}
          <div style={{ flex: '1 1 55%', display: 'flex', flexDirection: 'column', minHeight: 0, borderBottom: '1px solid var(--border-color)' }}>
            <div style={{
              padding: '0.75rem 0.9rem',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              borderBottom: '1px solid var(--border-color)',
            }}>
              <span style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-main)' }}>
                📚 講義知識庫 ({documents.length})
              </span>
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.docx,.xlsx,.pptx,.txt,.md,.csv,.png,.jpg,.jpeg,.webp,.mp4,.webm,.mp3,.m4a,video/mp4,video/webm,audio/*"
                onChange={handleQuickUpload}
                style={{ display: 'none' }}
              />
              <button
                type="button"
                className="primary"
                onClick={() => fileInputRef.current?.click()}
                style={{ fontSize: '0.72rem', padding: '0.25rem 0.55rem' }}
              >
                + 上傳
              </button>
            </div>

            {uploadStage && (
              <div style={{
                padding: '0.45rem 0.75rem',
                fontSize: '0.72rem',
                backgroundColor: uploadStage === 'error' ? 'var(--danger-bg)' : uploadStage === 'done' ? 'var(--success-bg)' : 'var(--primary-light)',
                color: uploadStage === 'error' ? 'var(--danger)' : uploadStage === 'done' ? 'var(--success)' : 'var(--primary)',
                borderBottom: '1px solid var(--border-color)',
                fontWeight: 600,
              }}>
                {uploadStage === 'uploading' && '⏳ 上傳中... '}
                {uploadStage === 'processing' && '🔍 文字擷取 / OCR 辨識中... '}
                {uploadStage === 'done' && '✓ 完成：'}
                {uploadMsg}
              </div>
            )}

            <div style={{ flex: 1, overflowY: 'auto', padding: '0.5rem' }}>
              {documents.length === 0 ? (
                <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', textAlign: 'center', padding: '1.5rem 0.5rem' }}>
                  尚無講義，點擊右上角「+ 上傳」開始建立知識庫
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                  {documents.map((doc) => {
                    const badge = getDocStatusBadge(doc);
                    const isPreviewing = previewState?.documentId === doc.id;
                    const isChecked = checkedDocIds.includes(doc.id);
                    return (
                      <div
                        key={doc.id}
                        onClick={() => setPreviewState({
                          documentId: doc.id,
                          filename: doc.original_filename,
                          fileExtension: doc.file_extension,
                          mimeType: doc.mime_type,
                        })}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '0.4rem',
                          padding: '0.45rem 0.5rem',
                          borderRadius: '8px',
                          cursor: 'pointer',
                          backgroundColor: isPreviewing ? 'var(--primary-light)' : 'transparent',
                          border: isPreviewing ? '1px solid var(--primary-border)' : '1px solid transparent',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={(e) => toggleDocCheck(doc.id, e)}
                          onClick={(e) => e.stopPropagation()}
                          title="勾選以限定 AI 檢索此講義"
                          style={{ cursor: 'pointer', flexShrink: 0 }}
                        />
                        <span style={{ fontSize: '0.95rem', flexShrink: 0 }}>
                          {isVideoDocument(doc) ? '🎬' : getFileIcon(doc.file_extension)}
                        </span>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{
                            fontSize: '0.78rem',
                            fontWeight: 600,
                            color: 'var(--text-main)',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }} title={doc.original_filename}>
                            {doc.original_filename}
                          </div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.25rem', marginTop: '0.12rem', alignItems: 'center' }}>
                            {isVideoDocument(doc) && (
                              <span style={{
                                fontSize: '0.64rem',
                                fontWeight: 700,
                                padding: '0.05rem 0.35rem',
                                borderRadius: '4px',
                                backgroundColor: 'var(--primary-light)',
                                color: 'var(--primary)',
                              }}>
                                🎬 影片
                              </span>
                            )}
                            <span style={{
                              display: 'inline-block',
                              fontSize: '0.66rem',
                              fontWeight: 600,
                              padding: '0.05rem 0.35rem',
                              borderRadius: '4px',
                              backgroundColor: badge.bg,
                              color: badge.color,
                            }}>
                              {badge.text}
                            </span>
                            {isVideoDocument(doc) && (
                              <button
                                type="button"
                                onClick={(e) => handleSummarizeVideo(doc, e)}
                                title="一鍵整理影片重點"
                                style={{
                                  fontSize: '0.64rem',
                                  padding: '0.05rem 0.35rem',
                                  borderRadius: '4px',
                                  backgroundColor: 'var(--surface-muted)',
                                  border: '1px solid var(--border-color)',
                                  color: 'var(--primary)',
                                }}
                              >
                                ✨ 重點
                              </button>
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => handleDeleteDoc(doc, e)}
                          title="刪除講義"
                          style={{
                            background: 'none',
                            border: 'none',
                            color: 'var(--text-muted)',
                            padding: '0.15rem 0.25rem',
                            fontSize: '0.75rem',
                            flexShrink: 0,
                          }}
                        >
                          🗑️
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* 下半部：歷史對話紀錄 */}
          <div style={{ flex: '1 1 45%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <div style={{
              padding: '0.7rem 0.9rem',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              borderBottom: '1px solid var(--border-color)',
            }}>
              <span style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-main)' }}>
                💬 歷史對話
              </span>
              <button
                type="button"
                className="secondary"
                onClick={handleNewChat}
                style={{ fontSize: '0.72rem', padding: '0.2rem 0.5rem' }}
              >
                + 新對話
              </button>
            </div>
            <div style={{ flex: 1, overflowY: 'auto', padding: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
              {sessions.length === 0 ? (
                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', textAlign: 'center', padding: '1.25rem 0.5rem' }}>
                  發問後將自動保存對話紀錄
                </div>
              ) : (
                sessions.map((s) => {
                  const isActive = s.id === activeSessionId;
                  return (
                    <div
                      key={s.id}
                      onClick={() => handleSelectSession(s.id)}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '0.35rem',
                        padding: '0.42rem 0.55rem',
                        borderRadius: '8px',
                        cursor: 'pointer',
                        fontSize: '0.78rem',
                        backgroundColor: isActive ? 'var(--primary-light)' : 'transparent',
                        border: isActive ? '1px solid var(--primary-border)' : '1px solid transparent',
                        color: isActive ? 'var(--primary)' : 'var(--text-main)',
                        fontWeight: isActive ? 600 : 400,
                      }}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {s.title}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => handleDeleteSession(s.id, e)}
                        title="刪除對話"
                        style={{
                          background: 'none',
                          border: 'none',
                          color: 'var(--text-muted)',
                          padding: '0 0.2rem',
                          fontSize: '0.72rem',
                        }}
                      >
                        ✕
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </aside>
      )}

      {/* 中間主工作區 */}
      <section className="workspace-center">
        <div style={{ flex: 1, overflowY: 'auto', padding: '1.25rem 1.25rem 0.75rem' }}>
          <div className="workspace-center-inner">
            {messages.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '2.5rem 1rem 1.5rem' }}>
                <div style={{
                  width: '52px',
                  height: '52px',
                  margin: '0 auto 0.9rem',
                  borderRadius: '14px',
                  backgroundColor: 'var(--primary-light)',
                  color: 'var(--primary)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '1.6rem',
                }}>
                  🎓
                </div>
                <h2 style={{ fontSize: '1.35rem', fontWeight: 700, color: 'var(--text-main)', marginBottom: '0.4rem' }}>
                  準備好研讀講義了嗎？
                </h2>
                <p style={{ fontSize: '0.88rem', color: 'var(--text-muted)', maxWidth: '520px', margin: '0 auto 1.75rem' }}>
                  點擊左側講義即可預覽原文，或在下方點選快捷指令直接向 AI 助教提問；所有回答皆附帶可跳轉的原文引用標籤。
                </p>

                <div className="quick-prompt-grid" style={{ textAlign: 'left', maxWidth: '640px', margin: '0 auto' }}>
                  {QUICK_PROMPTS.map((item, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => handleSend(item.prompt, item.mode)}
                      style={{
                        padding: '0.85rem 1rem',
                        borderRadius: '12px',
                        backgroundColor: 'var(--surface-color)',
                        border: '1px solid var(--border-color)',
                        boxShadow: 'var(--shadow-sm)',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.65rem',
                        textAlign: 'left',
                        color: 'var(--text-main)',
                      }}
                    >
                      <span style={{ fontSize: '1.25rem' }}>{item.icon}</span>
                      <div>
                        <div style={{ fontSize: '0.86rem', fontWeight: 600 }}>{item.label}</div>
                        <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)' }}>點擊立即執行</div>
                      </div>
                    </button>
                  ))}
                </div>

                {onOpenAiSettings && (
                  <div style={{ marginTop: '1.5rem' }}>
                    <button
                      type="button"
                      className="secondary"
                      onClick={onOpenAiSettings}
                      style={{ fontSize: '0.78rem', padding: '0.35rem 0.75rem' }}
                    >
                      ⚙️ 設定 AI 金鑰 / 切換 Gemini・Groq・OpenRouter
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '1.15rem', paddingBottom: '1rem' }}>
                {messages.map((msg, idx) => {
                  const isUser = msg.role === 'user';
                  const relatedUserQuestion = !isUser
                    ? ([...messages.slice(0, idx)].reverse().find((m) => m.role === 'user')?.content || '')
                    : '';
                  return (
                    <div
                      key={idx}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: isUser ? 'flex-end' : 'flex-start',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.3rem' }}>
                        <span style={{ fontSize: '0.74rem', fontWeight: 600, color: isUser ? 'var(--primary)' : 'var(--text-muted)' }}>
                          {isUser ? '您' : `AI 助教${msg.model ? ` · ${msg.model}` : ''}`}
                        </span>
                        <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>{msg.timestamp}</span>
                      </div>

                      <div style={{
                        position: 'relative',
                        maxWidth: isUser ? '82%' : '100%',
                        width: isUser ? 'auto' : '100%',
                        padding: isUser ? '0.65rem 1rem' : '0.9rem 1.15rem',
                        borderRadius: '12px',
                        backgroundColor: msg.isError
                          ? 'var(--warning-bg)'
                          : isUser
                            ? 'var(--user-bubble-bg)'
                            : 'var(--surface-color)',
                        color: isUser ? 'var(--user-bubble-text)' : 'var(--text-main)',
                        border: msg.isError
                          ? '1px solid var(--warning)'
                          : isUser
                            ? 'none'
                            : '1px solid var(--border-color)',
                        boxShadow: isUser ? 'none' : 'var(--shadow-sm)',
                      }}>
                        {!isUser && !msg.isError && msg.content && (
                          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.35rem', marginBottom: '0.25rem' }}>
                            <button
                              type="button"
                              onClick={() => setImportContent(msg.content)}
                              style={{
                                fontSize: '0.7rem',
                                padding: '0.18rem 0.5rem',
                                borderRadius: '6px',
                                backgroundColor: 'var(--surface-muted)',
                                border: '1px solid var(--border-color)',
                                color: 'var(--primary)',
                              }}
                            >
                              📥 匯入筆記本
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSaveToNote(msg, idx)}
                              style={{
                                fontSize: '0.7rem',
                                padding: '0.18rem 0.5rem',
                                borderRadius: '6px',
                                backgroundColor: 'var(--surface-muted)',
                                border: '1px solid var(--border-color)',
                                color: savedNoteIdx === idx ? 'var(--success)' : 'var(--text-muted)',
                              }}
                            >
                              {savedNoteIdx === idx ? '已存入筆記 ✓' : '📌 存為筆記'}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCopyMarkdown(msg.content, idx)}
                              style={{
                                fontSize: '0.7rem',
                                padding: '0.18rem 0.5rem',
                                borderRadius: '6px',
                                backgroundColor: 'var(--surface-muted)',
                                border: '1px solid var(--border-color)',
                                color: copiedIdx === idx ? 'var(--success)' : 'var(--text-muted)',
                              }}
                            >
                              {copiedIdx === idx ? '已複製 ✓' : '📋 複製 Markdown'}
                            </button>
                          </div>
                        )}

                        {isUser ? (
                          <div style={{ whiteSpace: 'pre-wrap', fontSize: '0.9rem' }}>{msg.content}</div>
                        ) : (
                          <MarkdownRenderer
                            content={msg.content || (loading ? '正在組織回答...' : '')}
                            sources={msg.citations || []}
                            onCitationClick={(num, _sources, _resolved, contextText, nth) => handleInlineCitationClick(msg.citations, num, relatedUserQuestion, contextText, nth)}
                            onTimestampClick={(sec) => handleTimestampJump(msg, sec)}
                          />
                        )}

                        {msg.quizQuestions && (
                          <InteractiveQuizCard questions={msg.quizQuestions} />
                        )}

                        {msg.flashcards && (
                          <InteractiveFlashcard flashcards={msg.flashcards} />
                        )}

                        {msg.isError && msg.retryPrompt && (
                          <div style={{ marginTop: '0.6rem' }}>
                            <button
                              type="button"
                              className="primary"
                              onClick={() => handleSend(msg.retryPrompt, msg.retryMode || 'ask')}
                              disabled={loading}
                              style={{ fontSize: '0.78rem', padding: '0.35rem 0.75rem' }}
                            >
                              🔄 重新發送上一則提問
                            </button>
                          </div>
                        )}
                      </div>

                      {/* 引用來源橫向卡片列表 */}
                      {!isUser && Array.isArray(msg.citations) && msg.citations.length > 0 && (
                        <div style={{ marginTop: '0.6rem', width: '100%' }}>
                          <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: '0.35rem' }}>
                            📚 參考來源
                          </div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                            {msg.citations.map((c, cIdx) => {
                              const pageNum = c.pageNumber ?? c.sourceLocation?.pageNumber ?? c.sourceLocation?.slideNumber;
                              const cleanedPreview = formatSourceSnippet(c.snippet || '');
                              const shortPreview = cleanedPreview.length > 60
                                ? `${cleanedPreview.slice(0, 60)}...`
                                : cleanedPreview;
                              return (
                                <button
                                  key={cIdx}
                                  type="button"
                                  onClick={() => openCitationInDrawer(c, relatedUserQuestion, msg.citations)}
                                  style={{
                                    display: 'flex',
                                    flexDirection: 'column',
                                    alignItems: 'flex-start',
                                    gap: '0.28rem',
                                    padding: '0.5rem 0.7rem',
                                    borderRadius: '10px',
                                    fontSize: '0.74rem',
                                    backgroundColor: 'var(--surface-color)',
                                    border: '1px solid var(--border-color)',
                                    color: 'var(--text-main)',
                                    textAlign: 'left',
                                    width: '230px',
                                    maxWidth: '100%',
                                    cursor: 'pointer',
                                  }}
                                  title="點擊於右側面板對照講義原文"
                                >
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', width: '100%' }}>
                                    <span style={{
                                      fontWeight: 700,
                                      color: 'var(--primary)',
                                      backgroundColor: 'var(--primary-light)',
                                      border: '1px solid var(--primary-border)',
                                      borderRadius: '9999px',
                                      padding: '0.05rem 0.4rem',
                                      fontSize: '0.7rem',
                                      flexShrink: 0,
                                    }}>
                                      [{c.citationIndex}]
                                    </span>
                                    <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                                      📄 {c.filename}
                                    </span>
                                    {pageNum && (
                                      <span style={{
                                        color: 'var(--primary)',
                                        fontWeight: 600,
                                        fontSize: '0.68rem',
                                        backgroundColor: 'var(--surface-muted)',
                                        padding: '0.05rem 0.35rem',
                                        borderRadius: '6px',
                                        flexShrink: 0,
                                      }}>
                                        第 {pageNum} 頁
                                      </span>
                                    )}
                                  </div>
                                  {shortPreview && (
                                    <div style={{
                                      fontSize: '0.71rem',
                                      color: 'var(--text-muted)',
                                      lineHeight: 1.45,
                                      display: '-webkit-box',
                                      WebkitLineClamp: 2,
                                      WebkitBoxOrient: 'vertical',
                                      overflow: 'hidden',
                                    }}>
                                      {shortPreview}
                                    </div>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}

                {loading && (
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    fontSize: '0.85rem',
                    color: 'var(--text-muted)',
                    padding: '0.5rem 0',
                  }}>
                    <span>⏳</span>
                    <span>正在檢索講義並生成附帶來源的回答...</span>
                  </div>
                )}
                <div ref={chatBottomRef} />
              </div>
            )}
          </div>
        </div>

        {/* 底部輸入與檢索範圍膠囊區 */}
        <div style={{
          borderTop: '1px solid var(--border-color)',
          backgroundColor: 'var(--surface-color)',
          padding: '0.75rem 1.25rem',
        }}>
          <div className="workspace-center-inner">
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', alignItems: 'center', marginBottom: '0.5rem' }}>
              <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)', fontWeight: 600 }}>檢索範圍：</span>
              <button
                type="button"
                onClick={() => setScopeMode('all')}
                style={{
                  padding: '0.2rem 0.65rem',
                  borderRadius: '9999px',
                  fontSize: '0.74rem',
                  fontWeight: 600,
                  backgroundColor: scopeMode === 'all' ? 'var(--primary-light)' : 'var(--surface-muted)',
                  color: scopeMode === 'all' ? 'var(--primary)' : 'var(--text-muted)',
                  border: scopeMode === 'all' ? '1px solid var(--primary-border)' : '1px solid var(--border-color)',
                }}
              >
                🌐 搜尋全部講義
              </button>
              <button
                type="button"
                onClick={() => {
                  if (checkedDocIds.length > 0) setScopeMode('selected');
                }}
                disabled={checkedDocIds.length === 0}
                style={{
                  padding: '0.2rem 0.65rem',
                  borderRadius: '9999px',
                  fontSize: '0.74rem',
                  fontWeight: 600,
                  backgroundColor: scopeMode === 'selected' ? 'var(--primary-light)' : 'var(--surface-muted)',
                  color: scopeMode === 'selected' ? 'var(--primary)' : 'var(--text-muted)',
                  border: scopeMode === 'selected' ? '1px solid var(--primary-border)' : '1px solid var(--border-color)',
                }}
                title={checkedDocIds.length === 0 ? '請先於左側講義庫勾選至少一份講義' : '僅針對勾選的講義提問'}
              >
                📌 僅針對勾選講義 ({checkedDocIds.length})
              </button>
              <div style={{ marginLeft: 'auto', display: 'flex', gap: '0.35rem' }}>
                <button
                  type="button"
                  onClick={() => handleSend('請根據講義內容製作 8 張翻面學習記憶卡。', 'flashcards')}
                  disabled={loading}
                  style={{
                    padding: '0.2rem 0.65rem',
                    borderRadius: '9999px',
                    fontSize: '0.74rem',
                    fontWeight: 600,
                    backgroundColor: 'var(--surface-muted)',
                    color: 'var(--primary)',
                    border: '1px solid var(--primary-border)',
                  }}
                >
                  🃏 生成記憶卡
                </button>
                <button
                  type="button"
                  onClick={() => handleSend('請根據講義內容出 5 題隨堂選擇題測驗我。', 'quiz')}
                  disabled={loading}
                  style={{
                    padding: '0.2rem 0.65rem',
                    borderRadius: '9999px',
                    fontSize: '0.74rem',
                    fontWeight: 600,
                    backgroundColor: 'var(--surface-muted)',
                    color: 'var(--primary)',
                    border: '1px solid var(--primary-border)',
                  }}
                >
                  🎯 出 5 題隨堂測驗
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <input
                type="text"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSend();
                  }
                }}
                placeholder="輸入您的問題（Enter 發送，點擊引用標籤可對照講義原文）..."
                disabled={loading}
                style={{
                  flex: 1,
                  padding: '0.65rem 0.9rem',
                  borderRadius: '10px',
                  fontSize: '0.88rem',
                  outline: 'none',
                }}
              />
              {loading ? (
                <button
                  type="button"
                  onClick={handleStopGeneration}
                  style={{
                    padding: '0 1.15rem',
                    whiteSpace: 'nowrap',
                    backgroundColor: 'var(--danger)',
                    color: '#ffffff',
                    fontWeight: 600,
                  }}
                >
                  ⏹ 停止生成
                </button>
              ) : (
                <button
                  type="button"
                  className="primary"
                  onClick={() => handleSend()}
                  disabled={!question.trim()}
                  style={{ padding: '0 1.25rem', whiteSpace: 'nowrap' }}
                >
                  發送
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* 右側抽屜面板：按需展開預覽講義 / 線上觀看影片 */}
      <RightPreviewDrawer
        previewState={previewState}
        onClose={() => setPreviewState(null)}
      />

      <ImportToNotebookModal
        isOpen={Boolean(importContent)}
        onClose={() => setImportContent('')}
        contentToImport={importContent}
        courses={courses}
      />
    </div>
  );
}
