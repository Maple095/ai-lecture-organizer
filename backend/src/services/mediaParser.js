import fs from 'fs';
import path from 'path';
import os from 'os';
import { v4 as uuidv4 } from 'uuid';
import ffmpeg from 'fluent-ffmpeg';
import ffmpegStatic from 'ffmpeg-static';

if (ffmpegStatic) {
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(ffmpegStatic, 0o755);
    } catch (err) {
      console.warn('[MediaParser] chmod ffmpegStatic warning:', err.message);
    }
  }
  ffmpeg.setFfmpegPath(ffmpegStatic);
}

export const WHISPER_SEGMENT_MAX_BYTES = 20 * 1024 * 1024; // 20 MB threshold before segmenting
export const SEGMENT_DURATION_SECONDS = 900; // 15 minutes per segment

export function formatTimestampLabel(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/**
 * 使用 FFmpeg 抽取單聲道、低位元率輕量化 MP3 語音軌 (-vn -ac 1 -ar 16000 -b:a 32k)
 */
export function extractLightweightAudio(inputPath, outputMp3Path) {
  return new Promise((resolve, reject) => {
    ffmpeg(inputPath)
      .outputOptions([
        '-vn',
        '-ac 1',
        '-ar 16000',
        '-b:a 32k',
        '-f mp3',
      ])
      .output(outputMp3Path)
      .on('end', () => resolve(outputMp3Path))
      .on('error', (err) => reject(new Error(`FFMPEG_EXTRACT_ERROR: ${err.message}`)))
      .run();
  });
}

/**
 * 若抽取後的 MP3 超過 20MB，自動以每 15 分鐘 (900 秒) 切分為多個小於 20MB 的片段
 */
export async function segmentAudioFile(mp3Path, segmentDir, segmentSeconds = SEGMENT_DURATION_SECONDS) {
  const stat = await fs.promises.stat(mp3Path);
  if (stat.size <= WHISPER_SEGMENT_MAX_BYTES) {
    return [{ path: mp3Path, offsetSeconds: 0 }];
  }

  await fs.promises.mkdir(segmentDir, { recursive: true });
  const pattern = path.join(segmentDir, 'part_%03d.mp3');

  await new Promise((resolve, reject) => {
    ffmpeg(mp3Path)
      .outputOptions([
        '-f segment',
        `-segment_time ${segmentSeconds}`,
        '-c copy',
      ])
      .output(pattern)
      .on('end', () => resolve())
      .on('error', (err) => reject(new Error(`FFMPEG_SEGMENT_ERROR: ${err.message}`)))
      .run();
  });

  const files = (await fs.promises.readdir(segmentDir))
    .filter((f) => f.endsWith('.mp3'))
    .sort();

  if (files.length === 0) {
    return [{ path: mp3Path, offsetSeconds: 0 }];
  }

  return files.map((file, idx) => ({
    path: path.join(segmentDir, file),
    offsetSeconds: idx * segmentSeconds,
  }));
}

/**
 * 呼叫 Groq / OpenAI Whisper API 進行單段語音轉文字
 */
export async function transcribeAudioSegment(segmentPath, { apiKey = null, baseUrl = null } = {}) {
  const groqKey = apiKey || process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY;
  if (!groqKey) {
    throw new Error('尚未設定 Groq API Key，請先至右上角 AI 設定填寫');
  }

  const isOpenAi = !process.env.GROQ_API_KEY && Boolean(process.env.OPENAI_API_KEY) && !baseUrl;
  const endpoint = baseUrl
    ? `${baseUrl.replace(/\/$/, '')}/audio/transcriptions`
    : (isOpenAi
      ? 'https://api.openai.com/v1/audio/transcriptions'
      : 'https://api.groq.com/openai/v1/audio/transcriptions');
  const model = isOpenAi ? 'whisper-1' : 'whisper-large-v3-turbo';

  const buffer = await fs.promises.readFile(segmentPath);
  const blob = new Blob([buffer], { type: 'audio/mpeg' });
  const form = new FormData();
  form.append('file', blob, path.basename(segmentPath));
  form.append('model', model);
  form.append('response_format', 'verbose_json');

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${groqKey}`,
    },
    body: form,
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`WHISPER_API_ERROR (${response.status}): ${errText || response.statusText}`);
  }

  const data = await response.json();
  const segments = Array.isArray(data.segments) && data.segments.length > 0
    ? data.segments.map((s) => ({
        start: Number(s.start || 0),
        end: Number(s.end || 0),
        text: String(s.text || '').trim(),
      })).filter((s) => s.text.length > 0)
    : (data.text ? [{ start: 0, end: 0, text: String(data.text).trim() }] : []);

  return {
    text: String(data.text || '').trim(),
    segments,
  };
}

/**
 * 解析教學影片／音訊：抽取輕量化 MP3 音軌 -> 超長自動切片 -> 依序 Whisper 轉錄並累加時間軸偏移 -> 清理暫存
 */
export async function parseMediaFile(inputFilePath, { filename = 'media.mp4', onProgress, apiKey, baseUrl } = {}) {
  const workDir = path.join(os.tmpdir(), `media-parse-${uuidv4()}`);
  const extractedMp3Path = path.join(workDir, 'extracted.mp3');
  const segmentDir = path.join(workDir, 'segments');

  await fs.promises.mkdir(workDir, { recursive: true });

  try {
    if (onProgress) onProgress({ current: 1, total: 10 });
    await extractLightweightAudio(inputFilePath, extractedMp3Path);

    if (onProgress) onProgress({ current: 3, total: 10 });
    const segments = await segmentAudioFile(extractedMp3Path, segmentDir);

    const sections = [];
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      const result = await transcribeAudioSegment(seg.path, { apiKey, baseUrl });

      for (const item of result.segments) {
        const absoluteSeconds = Math.floor(seg.offsetSeconds + item.start);
        const label = formatTimestampLabel(absoluteSeconds);
        sections.push({
          text: `[${label}] ${item.text}`,
          sourceLocation: {
            type: 'video',
            startSeconds: absoluteSeconds,
            timestampLabel: label,
          },
        });
      }

      if (onProgress) {
        const pctStep = 3 + Math.round(((i + 1) / segments.length) * 6);
        onProgress({ current: pctStep, total: 10 });
      }
    }

    if (sections.length === 0) {
      sections.push({
        text: `[00:00] ${filename}（未偵測到可辨識語音內容）`,
        sourceLocation: {
          type: 'video',
          startSeconds: 0,
          timestampLabel: '00:00',
        },
      });
    }

    return {
      parserType: 'media-whisper',
      parserVersion: 1,
      sections,
      metadata: {
        segmentCount: segments.length,
        ocrUsed: false,
      },
    };
  } finally {
    await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
