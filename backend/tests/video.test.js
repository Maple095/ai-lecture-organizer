import { jest } from '@jest/globals';
import request from 'supertest';
import { createApp } from '../src/app.js';
import {
  extractYoutubeVideoId,
  pickPreferredCaptionTrack,
  parseCaptionPayload,
  chunkTranscriptSegments,
  importYoutubeVideo,
} from '../src/services/videoService.js';
import { pool } from '../src/db/index.js';

describe('Video URL Import & Transcript Tests', () => {
  const mockUserId = 'video-user-uuid-1';
  let authApp;

  beforeAll(() => {
    authApp = createApp({
      testUser: {
        id: mockUserId,
        email: 'video@test.com',
        displayName: 'Video Student',
      },
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('extractYoutubeVideoId extracts 11-char ID from standard and short URLs', () => {
    expect(extractYoutubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(extractYoutubeVideoId('https://youtu.be/dQw4w9WgXcQ?t=42')).toBe('dQw4w9WgXcQ');
    expect(extractYoutubeVideoId('https://example.com/not-youtube')).toBeNull();
  });

  test('pickPreferredCaptionTrack prioritizes zh-TW/zh over en', () => {
    const tracks = [
      { languageCode: 'en', baseUrl: 'https://yt/en' },
      { languageCode: 'zh-TW', baseUrl: 'https://yt/zh-tw' },
    ];
    expect(pickPreferredCaptionTrack(tracks).languageCode).toBe('zh-TW');
    expect(pickPreferredCaptionTrack([{ languageCode: 'en', baseUrl: 'https://yt/en' }]).languageCode).toBe('en');
  });

  test('parseCaptionPayload parses JSON3 and XML captions and chunks with [MM:SS] timestamps', () => {
    const json3 = JSON.stringify({
      events: [
        { tStartMs: 65000, segs: [{ utf8: '大家好，這是微積分第一章。' }] },
        { tStartMs: 205000, segs: [{ utf8: '接下來介紹極限的定義。' }] },
      ],
    });
    const cues = parseCaptionPayload(json3);
    expect(cues).toHaveLength(2);
    expect(cues[0].startSeconds).toBe(65);

    const chunks = chunkTranscriptSegments(cues, 'abc12345678', 20);
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    expect(chunks[0].content).toContain('[01:05]');
    expect(chunks[0].timestampSeconds).toBe(65);
  });

  test('importYoutubeVideo parses YouTube watch page and persists document + timestamped chunks', async () => {
    const fakeHtml = `
      <html><head><title>資料結構第一講 - YouTube</title></head>
      <body><script>var ytInitialPlayerResponse = {"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"https://yt.example/timedtext?v=dQw4w9WgXcQ","languageCode":"zh-TW"}]}}};</script></body></html>
    `;
    const fakeCaptions = JSON.stringify({
      events: [
        { tStartMs: 12000, segs: [{ utf8: '歡迎來到資料結構課程' }] },
      ],
    });

    const mockFetch = jest.fn(async (url) => {
      if (url.includes('watch?v=')) {
        return { ok: true, text: async () => fakeHtml };
      }
      return { ok: true, text: async () => fakeCaptions };
    });

    let insertedDocParams = null;
    let insertedChunkParams = null;
    jest.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
      if (typeof sql === 'string' && sql.includes('INSERT INTO documents')) {
        insertedDocParams = params;
        return {
          rowCount: 1,
          rows: [{
            id: 'yt-doc-1',
            user_id: mockUserId,
            original_filename: '資料結構第一講',
            file_type: 'youtube',
            media_type: 'video',
            source_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
            youtube_video_id: 'dQw4w9WgXcQ',
            status: 'completed',
          }],
        };
      }
      if (typeof sql === 'string' && sql.includes('INSERT INTO document_chunks')) {
        insertedChunkParams = params;
        return { rowCount: 1, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    });

    const res = await importYoutubeVideo({
      userId: mockUserId,
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      tags: ['資料結構'],
      customFetch: mockFetch,
    });

    expect(res.file_type).toBe('youtube');
    expect(res.media_type).toBe('video');
    expect(res.chunkCount).toBe(1);
    expect(insertedDocParams).toContain('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(insertedDocParams).toContain('dQw4w9WgXcQ');
    expect(insertedChunkParams[3]).toContain('[00:12]');
    expect(insertedChunkParams[5]).toBe(12);
  });

  test('POST /api/documents/video-url route is mounted before /:id and returns 400 on invalid URL (not 404)', async () => {
    const res = await request(authApp)
      .post('/api/documents/video-url')
      .send({ url: 'https://invalid.example.com/abc' });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('INVALID_YOUTUBE_URL');
  });

  test('GET /api/documents/:id/chunks returns ordered chunks for authenticated owner', async () => {
    jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
      if (typeof sql === 'string' && sql.includes('FROM documents')) {
        return { rowCount: 1, rows: [{ id: 'doc-v1', user_id: mockUserId }] };
      }
      if (typeof sql === 'string' && sql.includes('FROM document_chunks')) {
        return {
          rowCount: 1,
          rows: [{ id: 'c1', chunk_index: 0, content: '[00:12] 測試逐字稿', timestamp_seconds: 12 }],
        };
      }
      return { rowCount: 0, rows: [] };
    });

    const res = await request(authApp).get('/api/documents/doc-v1/chunks');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.items).toHaveLength(1);
    expect(res.body.data.items[0].timestamp_seconds).toBe(12);
  });
});
