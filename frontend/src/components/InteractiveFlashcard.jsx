import React, { useState, useEffect, useCallback } from 'react';
import MarkdownRenderer from './MarkdownRenderer';

function formatCardSourceLocation(card) {
  if (!card) return '';
  if (card.timestamp) return ` · ${card.timestamp}`;
  if (!card.pageNumber) return '';
  const docName = String(card.sourceDoc || '').toLowerCase();
  const isMedia = /\.(mp4|webm|mp3|m4a)$/i.test(docName) || card.mediaType === 'video' || card.mediaType === 'audio';
  return isMedia ? ` · 片段 ${card.pageNumber}` : ` · p.${card.pageNumber}`;
}

export default function InteractiveFlashcard({ flashcards = [], deckId = null, deckTitle = '', onMasteredChange }) {
  const [currentIdx, setCurrentIdx] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [masteredSet, setMasteredSet] = useState(() => {
    const init = {};
    (flashcards || []).forEach((c, i) => {
      if (c?.mastered) init[c.index ?? i] = 'mastered';
    });
    return init;
  }); // { [cardIndex]: 'mastered' | 'review' }
  const [onlyUnmastered, setOnlyUnmastered] = useState(false);

  useEffect(() => {
    const init = {};
    (flashcards || []).forEach((c, i) => {
      if (c?.mastered) init[c.index ?? i] = 'mastered';
    });
    setMasteredSet(init);
    setCurrentIdx(0);
    setFlipped(false);
  }, [deckId, flashcards.length]);

  const visibleCards = onlyUnmastered
    ? flashcards.filter((c, i) => masteredSet[c.index ?? i] !== 'mastered')
    : flashcards;

  const safeIdx = visibleCards.length > 0 ? Math.min(currentIdx, visibleCards.length - 1) : 0;
  const currentCard = visibleCards[safeIdx] || null;
  const currentKey = currentCard ? (currentCard.index ?? safeIdx) : null;

  const goPrev = useCallback(() => {
    if (visibleCards.length <= 1) return;
    setFlipped(false);
    setCurrentIdx((prev) => (prev - 1 + visibleCards.length) % visibleCards.length);
  }, [visibleCards.length]);

  const goNext = useCallback(() => {
    if (visibleCards.length <= 1) return;
    setFlipped(false);
    setCurrentIdx((prev) => (prev + 1) % visibleCards.length);
  }, [visibleCards.length]);

  useEffect(() => {
    function handleKeyDown(e) {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Space') {
        e.preventDefault();
        setFlipped((f) => !f);
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        goPrev();
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        goNext();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    function handleCardClick() {
    const selectedText = typeof window !== 'undefined' ? window.getSelection()?.toString() : '';
    if (selectedText && selectedText.trim().length > 0) return;
    setFlipped((f) => !f);
  }

  function handleScrollAreaClick(e) {
    const { offsetX, offsetY } = e.nativeEvent;
    if (offsetX > e.currentTarget.clientWidth || offsetY > e.currentTarget.clientHeight) {
      e.stopPropagation();
    }
  }

  return () => window.removeEventListener('keydown', handleKeyDown);
  }, [goPrev, goNext]);

  if (!Array.isArray(flashcards) || flashcards.length === 0) return null;

  const masteredCount = flashcards.filter((c, i) => masteredSet[c.index ?? i] === 'mastered').length;

  function markCard(status) {
    if (currentKey === null) return;
    const nextSet = { ...masteredSet, [currentKey]: status };
    setMasteredSet(nextSet);
    if (onMasteredChange) {
      const updatedCards = flashcards.map((c, i) => ({
        ...c,
        mastered: nextSet[c.index ?? i] === 'mastered',
      }));
      onMasteredChange(updatedCards);
    }
    if (visibleCards.length > 1) {
      setTimeout(() => goNext(), 160);
    }
  }

  function handleCardClick() {
    const selectedText = typeof window !== 'undefined' ? window.getSelection()?.toString() : '';
    if (selectedText && selectedText.trim().length > 0) return;
    setFlipped((f) => !f);
  }

  function handleScrollAreaClick(e) {
    const { offsetX, offsetY } = e.nativeEvent;
    if (offsetX > e.currentTarget.clientWidth || offsetY > e.currentTarget.clientHeight) {
      e.stopPropagation();
    }
  }

  return (
    <div style={{
      marginTop: '0.65rem',
      padding: '1rem',
      borderRadius: '12px',
      backgroundColor: 'var(--surface-color)',
      border: '1px solid var(--border-color)',
      display: 'flex',
      flexDirection: 'column',
      gap: '0.8rem',
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
        <div style={{ fontWeight: 700, fontSize: '0.95rem', color: 'var(--primary)' }}>
          🃏 翻面學習記憶卡（已熟練 {masteredCount} / {flashcards.length}）
        </div>
        <button
          type="button"
          className={onlyUnmastered ? 'primary' : 'secondary'}
          onClick={() => { setOnlyUnmastered((v) => !v); setCurrentIdx(0); setFlipped(false); }}
          style={{ fontSize: '0.75rem', padding: '0.25rem 0.65rem' }}
        >
          {onlyUnmastered ? '顯示全部卡片' : '只練習未熟練卡片'}
        </button>
      </div>

      {!currentCard ? (
        <div style={{
          padding: '2rem',
          textAlign: 'center',
          borderRadius: '10px',
          backgroundColor: 'var(--success-bg)',
          color: 'var(--success)',
          fontWeight: 600,
          fontSize: '0.9rem',
        }}>
          🎉 所有記憶卡都已標記為「已熟練」！
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem', color: 'var(--text-muted)' }}>
            <span>第 {safeIdx + 1} / {visibleCards.length} 張（點擊卡片或按 Space 翻面，← → 切換）</span>
            <span>
              📄 {currentCard.sourceDoc}
              {formatCardSourceLocation(currentCard)}
            </span>
          </div>

          {/* 3D 翻轉容器 */}
          <div
            onClick={handleCardClick}
            style={{
              perspective: '1000px',
              cursor: 'pointer',
              height: '320px',
            }}
          >
            <div style={{
              position: 'relative',
              width: '100%',
              height: '320px',
              transformStyle: 'preserve-3d',
              transition: 'transform 0.45s cubic-bezier(0.22, 1, 0.36, 1)',
              transform: flipped ? 'rotateY(180deg)' : 'rotateY(0deg)',
            }}>
              {/* 正面 */}
              <div
                className="flashcard-face flashcard-face--front"
                style={{
                  position: 'absolute',
                  inset: 0,
                  backfaceVisibility: 'hidden',
                  backgroundColor: 'var(--surface-muted)',
                  border: '2px solid var(--primary-border)',
                  borderRadius: '12px',
                  padding: '1.25rem 1.5rem',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'center',
                  alignItems: 'center',
                  textAlign: 'center',
                  overflow: 'hidden',
                }}
              >
                <span style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--primary)', marginBottom: '0.5rem', textTransform: 'uppercase', flexShrink: 0 }}>
                  問題 / 核心名詞
                </span>
                <div
                  onClick={handleScrollAreaClick}
                  style={{
                    width: '100%',
                    maxHeight: '220px',
                    overflowY: 'auto',
                    fontSize: '1.28rem',
                    fontWeight: 700,
                    color: 'var(--text-main)',
                    lineHeight: 1.55,
                    wordBreak: 'break-word',
                    overflowWrap: 'anywhere',
                    padding: '0 0.25rem',
                  }}
                >
                  <MarkdownRenderer content={currentCard.front} />
                </div>
                <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '0.75rem', flexShrink: 0 }}>
                  點擊查看解答 ↻
                </span>
              </div>

              {/* 背面 */}
              <div
                className="flashcard-face flashcard-face--back"
                style={{
                  position: 'absolute',
                  inset: 0,
                  backfaceVisibility: 'hidden',
                  transform: 'rotateY(180deg)',
                  backgroundColor: 'var(--primary-light)',
                  border: '2px solid var(--primary)',
                  borderRadius: '12px',
                  padding: '1.25rem 1.5rem',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'flex-start',
                  alignItems: 'stretch',
                  textAlign: 'left',
                  overflow: 'hidden',
                }}
              >
                <span style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--primary)', marginBottom: '0.5rem', flexShrink: 0 }}>
                  精簡解答 / 定義
                </span>
                <div
                  onClick={handleScrollAreaClick}
                  style={{
                    flex: 1,
                    width: '100%',
                    maxHeight: '250px',
                    overflowY: 'auto',
                    fontSize: '0.96rem',
                    color: 'var(--text-main)',
                    lineHeight: 1.65,
                    textAlign: 'left',
                    wordBreak: 'break-word',
                    overflowWrap: 'anywhere',
                    paddingRight: '0.35rem',
                  }}
                >
                  <MarkdownRenderer content={currentCard.back} />
                </div>
              </div>
            </div>
          </div>

          {/* 底部控制與標記 */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
            <div style={{ display: 'flex', gap: '0.4rem' }}>
              <button type="button" className="secondary" onClick={goPrev} style={{ fontSize: '0.78rem', padding: '0.35rem 0.7rem' }}>
                ← 上一張
              </button>
              <button type="button" className="secondary" onClick={goNext} style={{ fontSize: '0.78rem', padding: '0.35rem 0.7rem' }}>
                下一張 →
              </button>
            </div>

            <div style={{ display: 'flex', gap: '0.45rem' }}>
              <button
                type="button"
                onClick={() => markCard('review')}
                style={{
                  fontSize: '0.78rem',
                  padding: '0.35rem 0.75rem',
                  backgroundColor: masteredSet[currentKey] === 'review' ? 'var(--danger-bg)' : 'var(--surface-muted)',
                  color: 'var(--danger)',
                  border: '1px solid var(--danger)',
                }}
              >
                ❌ 需再複習
              </button>
              <button
                type="button"
                onClick={() => markCard('mastered')}
                style={{
                  fontSize: '0.78rem',
                  padding: '0.35rem 0.75rem',
                  backgroundColor: masteredSet[currentKey] === 'mastered' ? 'var(--success-bg)' : 'var(--surface-muted)',
                  color: 'var(--success)',
                  border: '1px solid var(--success)',
                }}
              >
                ✅ 已熟練
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
