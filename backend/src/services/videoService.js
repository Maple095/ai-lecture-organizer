import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { query } from '../db/index.js';
import { normalizeTags } from './documentService.js';
import { tokenizeChinese2Gram } from './searchService.js';

export function extractYoutubeVideoId(url) {
  if (!url || typeof url !== 'string') return null;
  const match = url.trim().match(
    /(?:youtube\.com\/(?:watch\?.*v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/
  );
  return match ? match[1] : null;
}

export function formatTimestampLabel(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(parseInt(code, 10)))
    .replace(/\s+/g, ' ')
    .trim();
}

export function pickPreferredCaptionTrack(tracks = []) {
  if (!Array.isArray(tracks) || tracks.length === 0) return null;
  const priorities = [
    (t) => /^zh[-_]?(tw|hant)/i.test(t.languageCode || ''),
    (t) => /^zh/i.test(t.languageCode || ''),
    (t) => /^en/i.test(t.languageCode || ''),
  ];
  for (const matcher of priorities) {
    const found = tracks.find(matcher);
    if (found) return found;
  }
  return tracks[0];
}

export function parseCaptionPayload(rawText) {
  if (!rawText || typeof rawText !== 'string') return [];
  const trimmed = rawText.trim();

  // 1. JSON3 格式
  if (trimmed.startsWith('{')) {
    try {
      const json = JSON.parse(trimmed);
      const events = Array.isArray(json.events) ? json.events : [];
      const cues = [];
      for (const ev of events) {
        if (!Array.isArray(ev.segs)) continue;
        const text = decodeHtmlEntities(ev.segs.map((s) => s.utf8 || '').join(''));
        if (!text) continue;
        cues.push({
          startSeconds: Math.floor((ev.tStartMs || 0) / 1000),
          text,
        });
      }
      if (cues.length > 0) return cues;
    } catch {
      // fallback to XML
    }
  }

  // 2. XML timedtext 格式 (<text start="12.3" dur="4.1">...</text>)
  const cues = [];
  const xmlRegex = /<text\b[^>]*\bstart="([\d.]+)"[^>]*>([\s\S]*?)<\/text>/g;
  let match;
  while ((match = xmlRegex.exec(trimmed)) !== null) {
    const startSeconds = Math.floor(parseFloat(match[1]) || 0);
    const text = decodeHtmlEntities(match[2].replace(/<[^>]+>/g, ''));
    if (text) cues.push({ startSeconds, text });
  }
  return cues;
}

function extractCaptionTracksFromHtml(html) {
  const idx = html.indexOf('"captionTracks":');
  if (idx === -1) return [];
  const startBracket = html.indexOf('[', idx);
  if (startBracket === -1) return [];

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = startBracket; i < html.length; i++) {
    const ch = html[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (!inString) {
      if (ch === '[') depth += 1;
      else if (ch === ']') {
        depth -= 1;
        if (depth === 0) {
          try {
            return JSON.parse(html.slice(startBracket, i + 1));
          } catch {
            return [];
          }
        }
      }
    }
  }
  return [];
}

function extractTitleFromHtml(html, videoId) {
  const ogMatch = html.match(/<meta\s+property="og:title"\s+content="([^"]+)"/i);
  if (ogMatch && ogMatch[1]) return decodeHtmlEntities(ogMatch[1]);
  const titleMatch = html.match(/<title>([\s\S]*?)<\/title>/i);
  if (titleMatch && titleMatch[1]) {
    return decodeHtmlEntities(titleMatch[1].replace(/\s*-\s*YouTube\s*$/i, ''));
  }
  return `YouTube 影片 (${videoId})`;
}

export function chunkTranscriptSegments(cues, videoId, targetChars = 420) {
  if (!Array.isArray(cues) || cues.length === 0) return [];
  const chunks = [];
  let currentTexts = [];
  let currentStart = cues[0].startSeconds || 0;
  let currentLength = 0;

  for (const cue of cues) {
    const cleanText = (cue.text || '').trim();
    if (!cleanText) continue;

    if (currentLength > 0 && currentLength + cleanText.length > targetChars) {
      const tsLabel = formatTimestampLabel(currentStart);
      chunks.push({
        chunkIndex: chunks.length,
        timestampSeconds: currentStart,
        content: `[${tsLabel}] ${currentTexts.join(' ')}`,
        sourceLocation: {
          type: 'youtube',
          videoId,
          startSeconds: currentStart,
          timestampLabel: tsLabel,
        },
      });
      currentTexts = [];
      currentStart = cue.startSeconds || 0;
      currentLength = 0;
    }

    if (currentTexts.length === 0) {
      currentStart = cue.startSeconds || 0;
    }
    currentTexts.push(cleanText);
    currentLength += cleanText.length + 1;
  }

  if (currentTexts.length > 0) {
    const tsLabel = formatTimestampLabel(currentStart);
    chunks.push({
      chunkIndex: chunks.length,
      timestampSeconds: currentStart,
      content: `[${tsLabel}] ${currentTexts.join(' ')}`,
      sourceLocation: {
        type: 'youtube',
        videoId,
        startSeconds: currentStart,
        timestampLabel: tsLabel,
      },
    });
  }

  return chunks;
}

/**
 * 擷取 YouTube 影片標題與帶時間戳記之字幕
 */
export async function fetchYoutubeTranscript(videoId, customFetch = null) {
  const fetchImpl = customFetch || globalThis.fetch;
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;

  const pageRes = await fetchImpl(watchUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8',
    },
  });
  if (!pageRes.ok) {
    const err = new Error(`無法讀取 YouTube 影片頁面 (HTTP ${pageRes.status})`);
    err.code = 'YOUTUBE_FETCH_FAILED';
    err.status = 502;
    throw err;
  }

  const html = await pageRes.text();
  const title = extractTitleFromHtml(html, videoId);
  const tracks = extractCaptionTracksFromHtml(html);
  const selectedTrack = pickPreferredCaptionTrack(tracks);

  if (!selectedTrack || !selectedTrack.baseUrl) {
    const err = new Error('此 YouTube 影片未提供可用字幕（CC），無法自動擷取逐字稿');
    err.code = 'NO_CAPTIONS_AVAILABLE';
    err.status = 422;
    throw err;
  }

  const captionUrl = selectedTrack.baseUrl.includes('fmt=')
    ? selectedTrack.baseUrl
    : `${selectedTrack.baseUrl}&fmt=json3`;

  const capRes = await fetchImpl(captionUrl, {
    headers: { 'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8' },
  });
  if (!capRes.ok) {
    const err = new Error(`無法下載 YouTube 字幕內容 (HTTP ${capRes.status})`);
    err.code = 'YOUTUBE_CAPTION_FETCH_FAILED';
    err.status = 502;
    throw err;
  }

  const capBody = await capRes.text();
  const cues = parseCaptionPayload(capBody);
  if (cues.length === 0) {
    const err = new Error('此 YouTube 影片字幕內容為空，無法建立時間軸索引');
    err.code = 'EMPTY_CAPTIONS';
    err.status = 422;
    throw err;
  }

  return {
    title,
    languageCode: selectedTrack.languageCode || 'unknown',
    cues,
  };
}

/**
 * 匯入 YouTube 影片連結並建立 documents 與時間戳記 document_chunks
 */
export async function importYoutubeVideo({
  userId,
  url,
  courseId = null,
  tags = [],
  customFetch = null,
}) {
  const videoId = extractYoutubeVideoId(url);
  if (!videoId) {
    const err = new Error('請提供有效的 YouTube 影片網址');
    err.code = 'INVALID_YOUTUBE_URL';
    err.status = 400;
    throw err;
  }

  const normalizedCourseId = courseId && courseId !== 'uncategorized' ? courseId : null;
  if (normalizedCourseId) {
    const courseRes = await query(
      'SELECT id FROM courses WHERE id = $1 AND user_id = $2',
      [normalizedCourseId, userId]
    );
    if (courseRes.rowCount === 0) {
      const err = new Error('指定的課程資料夾不存在或您無權限使用');
      err.code = 'COURSE_NOT_FOUND';
      err.status = 404;
      throw err;
    }
  }

  const normalizedTags = normalizeTags(tags);
  const { title, languageCode, cues } = await fetchYoutubeTranscript(videoId, customFetch);
  const chunks = chunkTranscriptSegments(cues, videoId);

  const docId = uuidv4();
  const cleanUrl = url.trim();
  const checksum = crypto.createHash('sha256').update(cleanUrl).digest('hex');

  const insertDocSql = `
    INSERT INTO documents (
      id, user_id, course_id, original_filename, storage_path, file_size,
      mime_type, file_extension, checksum_sha256, status, processing_version,
      retry_count, reprocess_count, tags, file_data, file_type, media_type,
      source_url, youtube_video_id, parser_type, parser_version, processing_progress
    ) VALUES (
      $1, $2, $3, $4, '', 0,
      'video/youtube', '.youtube', $5, 'completed', 1,
      0, 0, $6, NULL, 'youtube', 'video',
      $7, $8, 'youtube_transcript', '1.0.0', 100
    )
    RETURNING id, user_id, course_id, original_filename, file_size, mime_type,
              file_extension, status, tags, file_type, media_type, source_url,
              youtube_video_id, processing_progress, created_at, updated_at;
  `;

  const docRes = await query(insertDocSql, [
    docId,
    userId,
    normalizedCourseId,
    title.slice(0, 255),
    checksum,
    normalizedTags,
    cleanUrl,
    videoId,
  ]);

  const insertChunkSql = `
    INSERT INTO document_chunks (
      document_id, user_id, chunk_index, content, source_location, timestamp_seconds, chunking_version, search_vector
    ) VALUES ($1, $2, $3, $4, $5, $6, 1, to_tsvector('simple', $7));
  `;

  for (const chunk of chunks) {
    const tokens = tokenizeChinese2Gram(chunk.content).join(' ');
    await query(insertChunkSql, [
      docId,
      userId,
      chunk.chunkIndex,
      chunk.content,
      JSON.stringify(chunk.sourceLocation),
      chunk.timestampSeconds,
      tokens,
    ]);
  }

  return {
    ...docRes.rows[0],
    chunkCount: chunks.length,
    languageCode,
  };
}
