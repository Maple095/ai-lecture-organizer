import { jest } from '@jest/globals';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import AdmZip from 'adm-zip';
import { createApp } from '../src/app.js';
import { storageAdapter } from '../src/storage/index.js';
import { pool } from '../src/db/index.js';
import { resolveGeminiModel, extractProviderErrorMessage } from '../src/ai/providerAdapter.js';
import { renderPptxPreviewHtml, escapeHtml } from '../src/services/previewService.js';

function buildPptx(slides) {
  const zip = new AdmZip();
  slides.forEach((texts, i) => {
    const xml = `<p:sld>${texts.map(t => `<a:t>${t}</a:t>`).join('')}</p:sld>`;
    zip.addFile(`ppt/slides/slide${i + 1}.xml`, Buffer.from(xml));
  });
  return zip.toBuffer();
}

describe('Gemini 404 fix & PPTX HTML preview', () => {
  afterEach(() => jest.restoreAllMocks());

  test('resolveGeminiModel replaces retired/invalid models and keeps valid ones', () => {
    expect(resolveGeminiModel('gemini-1.5-flash')).toBe('gemini-2.5-flash');
    expect(resolveGeminiModel('gpt-4o-mini')).toBe('gemini-2.5-flash');
    expect(resolveGeminiModel('')).toBe('gemini-2.5-flash');
    expect(resolveGeminiModel('models/gemini-2.0-flash')).toBe('gemini-2.0-flash');
    expect(resolveGeminiModel('gemini-2.5-pro')).toBe('gemini-2.5-pro');
  });

  test('extractProviderErrorMessage handles Gemini array-wrapped errors', () => {
    expect(extractProviderErrorMessage([{ error: { message: 'model not found' } }])).toBe('model not found');
    expect(extractProviderErrorMessage({ error: { message: 'bad key' } })).toBe('bad key');
    expect(extractProviderErrorMessage({})).toBeNull();
  });

  test('renderPptxPreviewHtml renders slide text and escapes HTML', async () => {
    const html = await renderPptxPreviewHtml(buildPptx([['第一章', '雲端運算'], ['<script>x</script>']]), 'a.pptx');
    expect(html).toContain('投影片 1 / 2');
    expect(html).toContain('第一章');
    expect(html).toContain('雲端運算');
    expect(html).not.toContain('<script>x</script>');
    expect(escapeHtml('<b>')).toBe('&lt;b&gt;');
  });

  test('GET /api/documents/:id/preview serves PPTX as inline HTML instead of download', async () => {
    const dir = path.join(process.cwd(), 'tmp_test_storage_pptx');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'deck.pptx');
    fs.writeFileSync(file, buildPptx([['雲端簡報標題', '重點一']]));

    jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
      if (typeof sql === 'string' && sql.includes('SELECT id, user_id')) {
        return {
          rowCount: 1,
          rows: [{
            id: 'p1', user_id: 'u1', original_filename: '簡報.pptx', storage_path: 'x/deck.pptx',
            file_extension: '.pptx', mime_type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            file_size: 1, checksum_sha256: 'h',
          }],
        };
      }
      return { rowCount: 0, rows: [] };
    });
    jest.spyOn(storageAdapter, 'readFile').mockResolvedValue(fs.readFileSync(file));

    const app = createApp({ testUser: { id: 'u1', email: 'a@b.com', displayName: 'U' } });
    const res = await request(app).get('/api/documents/p1/preview');
    fs.rmSync(dir, { recursive: true, force: true });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.headers['content-disposition']).toBe('inline');
    expect(res.text).toContain('雲端簡報標題');
  });
});
