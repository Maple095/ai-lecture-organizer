import { v4 as uuidv4 } from 'uuid';
import { query } from '../db/index.js';

const VALID_TEMPLATES = new Set(['blank', 'lined', 'grid', 'dotted', 'cornell']);

export function normalizePaperTemplate(tpl) {
  if (!tpl || typeof tpl !== 'string') return 'lined';
  const clean = tpl.trim().toLowerCase();
  return VALID_TEMPLATES.has(clean) ? clean : 'lined';
}

export async function listNotebooks({ userId, courseId = null }) {
  const params = [userId];
  let scopeSql = '';
  if (courseId === 'uncategorized') {
    scopeSql = ' AND n.course_id IS NULL';
  } else if (courseId && courseId !== 'all') {
    params.push(courseId);
    scopeSql = ` AND n.course_id = $${params.length}`;
  }

  const sql = `
    SELECT n.id, n.user_id, n.course_id, n.title, n.cover_color, n.paper_template,
           n.created_at, n.updated_at,
           c.name AS course_name,
           c.color AS course_color,
           (SELECT COUNT(*)::int FROM notebook_pages p WHERE p.notebook_id = n.id) AS page_count
    FROM notebooks n
    LEFT JOIN courses c ON c.id = n.course_id AND c.user_id = n.user_id
    WHERE n.user_id = $1${scopeSql}
    ORDER BY n.updated_at DESC, n.created_at DESC;
  `;
  const res = await query(sql, params);
  return res.rows;
}

export async function createNotebook({
  userId,
  courseId = null,
  title,
  coverColor = '#2563eb',
  paperTemplate = 'lined',
}) {
  const cleanTitle = typeof title === 'string' && title.trim() ? title.trim().slice(0, 255) : '未命名筆記本';
  const cleanColor = typeof coverColor === 'string' && coverColor.trim() ? coverColor.trim().slice(0, 30) : '#2563eb';
  const cleanTemplate = normalizePaperTemplate(paperTemplate);
  const normalizedCourseId = courseId && courseId !== 'all' && courseId !== 'uncategorized' ? courseId : null;

  const notebookId = uuidv4();
  const insertNotebookSql = `
    INSERT INTO notebooks (id, user_id, course_id, title, cover_color, paper_template)
    VALUES ($1, $2, $3, $4, $5, $6)
    RETURNING id, user_id, course_id, title, cover_color, paper_template, created_at, updated_at;
  `;
  const nbRes = await query(insertNotebookSql, [
    notebookId,
    userId,
    normalizedCourseId,
    cleanTitle,
    cleanColor,
    cleanTemplate,
  ]);
  const notebook = nbRes.rows[0];

  // 自動建立第 1 頁，讓使用者建立後即可開始書寫
  const pageId = uuidv4();
  const insertPageSql = `
    INSERT INTO notebook_pages (id, notebook_id, page_order, paper_template, strokes_json, text_blocks_json)
    VALUES ($1, $2, 1, $3, '[]'::jsonb, '[]'::jsonb)
    RETURNING id, notebook_id, page_order, paper_template, strokes_json, text_blocks_json, updated_at;
  `;
  const pageRes = await query(insertPageSql, [pageId, notebook.id, cleanTemplate]);

  return {
    ...notebook,
    page_count: 1,
    initialPage: pageRes.rows[0],
  };
}

export async function updateNotebook({ id, userId, title, courseId, coverColor, paperTemplate }) {
  const existingRes = await query(
    'SELECT id, title, course_id, cover_color, paper_template FROM notebooks WHERE id = $1 AND user_id = $2;',
    [id, userId]
  );
  if (existingRes.rowCount === 0) {
    const err = new Error('查無此筆記本或您無權限修改');
    err.code = 'NOTEBOOK_NOT_FOUND';
    err.status = 404;
    throw err;
  }

  const existing = existingRes.rows[0];
  const nextTitle = title !== undefined && String(title).trim()
    ? String(title).trim().slice(0, 255)
    : existing.title;
  const nextCourseId = courseId !== undefined
    ? (courseId && courseId !== 'all' && courseId !== 'uncategorized' ? courseId : null)
    : existing.course_id;
  const nextColor = coverColor !== undefined && String(coverColor).trim()
    ? String(coverColor).trim().slice(0, 30)
    : existing.cover_color;
  const nextTemplate = paperTemplate !== undefined
    ? normalizePaperTemplate(paperTemplate)
    : existing.paper_template;

  const res = await query(
    `UPDATE notebooks
     SET title = $1, course_id = $2, cover_color = $3, paper_template = $4, updated_at = NOW()
     WHERE id = $5 AND user_id = $6
     RETURNING id, user_id, course_id, title, cover_color, paper_template, created_at, updated_at;`,
    [nextTitle, nextCourseId, nextColor, nextTemplate, id, userId]
  );
  return res.rows[0];
}

export async function deleteNotebook({ id, userId }) {
  const res = await query(
    'DELETE FROM notebooks WHERE id = $1 AND user_id = $2 RETURNING id;',
    [id, userId]
  );
  if (res.rowCount === 0) {
    const err = new Error('查無此筆記本或您無權限刪除');
    err.code = 'NOTEBOOK_NOT_FOUND';
    err.status = 404;
    throw err;
  }
  return { deletedId: id };
}

export async function listNotebookPages({ notebookId, userId }) {
  const nbRes = await query(
    'SELECT id, title, cover_color, paper_template FROM notebooks WHERE id = $1 AND user_id = $2;',
    [notebookId, userId]
  );
  if (nbRes.rowCount === 0) {
    const err = new Error('查無此筆記本或您無權限存取');
    err.code = 'NOTEBOOK_NOT_FOUND';
    err.status = 404;
    throw err;
  }

  const pagesRes = await query(
    `SELECT id, notebook_id, page_order, paper_template, strokes_json, text_blocks_json, updated_at
     FROM notebook_pages
     WHERE notebook_id = $1
     ORDER BY page_order ASC, updated_at ASC;`,
    [notebookId]
  );

  return {
    notebook: nbRes.rows[0],
    pages: pagesRes.rows,
  };
}

export async function createNotebookPage({ notebookId, userId, paperTemplate = null }) {
  const nbRes = await query(
    'SELECT id, paper_template FROM notebooks WHERE id = $1 AND user_id = $2;',
    [notebookId, userId]
  );
  if (nbRes.rowCount === 0) {
    const err = new Error('查無此筆記本或您無權限操作');
    err.code = 'NOTEBOOK_NOT_FOUND';
    err.status = 404;
    throw err;
  }

  const maxRes = await query(
    'SELECT COALESCE(MAX(page_order), 0)::int AS max_order FROM notebook_pages WHERE notebook_id = $1;',
    [notebookId]
  );
  const nextOrder = (maxRes.rows[0]?.max_order || 0) + 1;
  const tpl = normalizePaperTemplate(paperTemplate || nbRes.rows[0].paper_template);
  const pageId = uuidv4();

  const pageRes = await query(
    `INSERT INTO notebook_pages (id, notebook_id, page_order, paper_template, strokes_json, text_blocks_json)
     VALUES ($1, $2, $3, $4, '[]'::jsonb, '[]'::jsonb)
     RETURNING id, notebook_id, page_order, paper_template, strokes_json, text_blocks_json, updated_at;`,
    [pageId, notebookId, nextOrder, tpl]
  );

  await query('UPDATE notebooks SET updated_at = NOW() WHERE id = $1;', [notebookId]);
  return pageRes.rows[0];
}

export async function updateNotebookPage({ pageId, userId, paperTemplate, strokesJson, textBlocksJson }) {
  const checkRes = await query(
    `SELECT p.id, p.notebook_id, p.paper_template, p.strokes_json, p.text_blocks_json
     FROM notebook_pages p
     JOIN notebooks n ON n.id = p.notebook_id
     WHERE p.id = $1 AND n.user_id = $2;`,
    [pageId, userId]
  );
  if (checkRes.rowCount === 0) {
    const err = new Error('查無此筆記頁面或您無權限修改');
    err.code = 'PAGE_NOT_FOUND';
    err.status = 404;
    throw err;
  }

  const existing = checkRes.rows[0];
  const nextTemplate = paperTemplate !== undefined ? normalizePaperTemplate(paperTemplate) : existing.paper_template;
  const nextStrokes = Array.isArray(strokesJson) ? strokesJson : (existing.strokes_json || []);
  const nextTextBlocks = Array.isArray(textBlocksJson) ? textBlocksJson : (existing.text_blocks_json || []);

  const res = await query(
    `UPDATE notebook_pages
     SET paper_template = $1,
         strokes_json = $2::jsonb,
         text_blocks_json = $3::jsonb,
         updated_at = NOW()
     WHERE id = $4
     RETURNING id, notebook_id, page_order, paper_template, strokes_json, text_blocks_json, updated_at;`,
    [nextTemplate, JSON.stringify(nextStrokes), JSON.stringify(nextTextBlocks), pageId]
  );

  await query('UPDATE notebooks SET updated_at = NOW() WHERE id = $1;', [existing.notebook_id]);
  return res.rows[0];
}

export async function deleteNotebookPage({ pageId, userId }) {
  const checkRes = await query(
    `SELECT p.id, p.notebook_id
     FROM notebook_pages p
     JOIN notebooks n ON n.id = p.notebook_id
     WHERE p.id = $1 AND n.user_id = $2;`,
    [pageId, userId]
  );
  if (checkRes.rowCount === 0) {
    const err = new Error('查無此筆記頁面或您無權限刪除');
    err.code = 'PAGE_NOT_FOUND';
    err.status = 404;
    throw err;
  }

  const notebookId = checkRes.rows[0].notebook_id;
  const countRes = await query(
    'SELECT COUNT(*)::int AS cnt FROM notebook_pages WHERE notebook_id = $1;',
    [notebookId]
  );
  if ((countRes.rows[0]?.cnt || 0) <= 1) {
    const err = new Error('筆記本至少需保留 1 頁，無法刪除最後一頁');
    err.code = 'CANNOT_DELETE_LAST_PAGE';
    err.status = 400;
    throw err;
  }

  await query('DELETE FROM notebook_pages WHERE id = $1;', [pageId]);
  await query('UPDATE notebooks SET updated_at = NOW() WHERE id = $1;', [notebookId]);
  return { deletedPageId: pageId, notebookId };
}
