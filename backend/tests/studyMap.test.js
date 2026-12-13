import { jest } from '@jest/globals';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { searchService } from '../src/services/searchService.js';
import { aiProvider } from '../src/ai/providerAdapter.js';
import { pool } from '../src/db/index.js';
import { parseStudyMapJson, studyMapToMarkdown } from '../src/services/aiService.js';

const SAMPLE = {
  title: '雲端服務模型',
  mindmap: {
    label: '雲端運算',
    children: [
      { label: '服務模型', sources: [1], children: [{ label: 'IaaS', note: '提供虛擬機器', sources: ['來源 1'] }, { label: 'PaaS' }] },
      { label: '部署模型', sources: [99], children: [{ label: '公有雲' }] },
    ],
  },
  tables: [
    { title: '服務模型比較', columns: ['模型', '使用者負責', '例子'], rows: [['IaaS', 'OS 與應用', 'EC2'], ['SaaS', '帳號與資料', 'Gmail | Docs']], sources: [1] },
    { title: '壞表格', columns: ['只有一欄'], rows: [['x']] },
  ],
};

describe('一鍵生成心智圖與表格', () => {
  afterEach(() => jest.restoreAllMocks());

  test('解析並正規化：來源編號、深度、表格欄數', () => {
    const map = parseStudyMapJson('```json\n' + JSON.stringify(SAMPLE) + '\n```', 2);
    expect(map.title).toBe('雲端服務模型');
    expect(map.mindmap.children).toHaveLength(2);
    expect(map.mindmap.children[0].children[0]).toMatchObject({ label: 'IaaS', note: '提供虛擬機器', sources: [1] });
    // 超出範圍的來源編號會被濾掉
    expect(map.mindmap.children[1].sources).toEqual([]);
    expect(map.tables).toHaveLength(1);
    const ids = [];
    const walk = (n) => { ids.push(n.id); n.children.forEach(walk); };
    walk(map.mindmap);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('深度超過 4 層會被截斷；格式錯誤拋出可辨識的錯誤', () => {
    let deep = { label: 'L5' };
    for (let i = 4; i >= 1; i -= 1) deep = { label: `L${i}`, children: [deep] };
    const map = parseStudyMapJson(JSON.stringify({ mindmap: deep }), 0);
    expect(map.mindmap.children[0].children[0].children[0].children).toEqual([]);
    expect(() => parseStudyMapJson('not json', 1)).toThrow('AI_STUDY_MAP_PARSE_ERROR');
    expect(() => parseStudyMapJson(JSON.stringify({ mindmap: { label: '只有根' } }), 1)).toThrow('缺少內容');
  });

  test('轉成 Markdown 時表格內的 | 會被跳脫', () => {
    const md = studyMapToMarkdown(parseStudyMapJson(JSON.stringify(SAMPLE), 2));
    expect(md).toContain('- **雲端運算**');
    expect(md).toContain('    - **IaaS**：提供虛擬機器 [來源 1]');
    expect(md).toContain('| 模型 | 使用者負責 | 例子 |');
    expect(md).toContain('Gmail \\| Docs');
  });

  test('POST /api/chat/study-map 回傳心智圖、表格與引用來源，並可存成筆記', async () => {
    jest.spyOn(searchService, 'getChunksByScope').mockResolvedValue([
      { id: 'c1', document_id: 'd1', chunk_index: 0, content: 'IaaS 提供虛擬機器', page_number: 2, file_extension: '.pdf',
        source_location: { type: 'pdf', pageNumber: 2 }, original_filename: '雲端.pdf' },
    ]);
    jest.spyOn(aiProvider, 'generateChatCompletion').mockResolvedValue({ content: JSON.stringify(SAMPLE), usage: {}, model: 'test-model' });
    const insert = jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
      if (String(sql).includes('INSERT INTO notes')) return { rowCount: 1, rows: [{ id: 'note-1', title: 't' }] };
      return { rowCount: 0, rows: [] };
    });

    const app = createApp({ testUser: { id: '11111111-1111-1111-1111-111111111111', email: 'a@b.c', displayName: 'A' } });
    const res = await request(app).post('/api/chat/study-map').send({ documentId: 'd1', saveAsNote: true });
    expect(res.status).toBe(200);
    expect(res.body.data.mindmap.label).toBe('雲端運算');
    expect(res.body.data.tables[0].columns).toEqual(['模型', '使用者負責', '例子']);
    expect(res.body.data.citations[0]).toMatchObject({ citationIndex: 1, documentId: 'd1', pageNumber: 2 });
    expect(res.body.data.note.id).toBe('note-1');
    expect(insert.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO notes'))).toBe(true);
  });

  test('AI 回傳壞掉的 JSON 時回 502，讓使用者重試', async () => {
    jest.spyOn(searchService, 'getChunksByScope').mockResolvedValue([
      { id: 'c1', document_id: 'd1', chunk_index: 0, content: 'x', source_location: {}, original_filename: 'a.txt' },
    ]);
    jest.spyOn(aiProvider, 'generateChatCompletion').mockResolvedValue({ content: '抱歉我無法', usage: {}, model: 'm' });
    jest.spyOn(pool, 'query').mockResolvedValue({ rowCount: 0, rows: [] });
    const app = createApp({ testUser: { id: '11111111-1111-1111-1111-111111111111', email: 'a@b.c', displayName: 'A' } });
    const res = await request(app).post('/api/chat/study-map').send({ documentId: 'd1' });
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('AI_PARSE_ERROR');
  });
});
