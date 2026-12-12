import { v4 as uuidv4 } from 'uuid';
import { query } from '../db/index.js';
import { storageAdapter } from '../storage/index.js';

async function cleanupOrphanedNotebookAssets(docIds = [], userId) {
  const uniqueIds = Array.from(new Set((docIds || []).filter(Boolean)));
  for (const docId of uniqueIds) {
    try {
      const res = await query(
        `SELECT id, storage_path
         FROM documents d
         WHERE d.id = $1
           AND d.user_id = $2
           AND d.is_notebook_asset IS TRUE
           AND NOT EXISTS (
             SELECT 1 FROM notebook_pages p WHERE p.background_doc_id = d.id
           );`,
        [docId, userId]
      );
      if (res.rowCount > 0) {
        const asset = res.rows[0];
        if (asset.storage_path) {
          await storageAdapter.deleteFile(asset.storage_path);
        }
        await query(
          'DELETE FROM documents WHERE id = $1 AND user_id = $2 AND is_notebook_asset IS TRUE;',
          [docId, userId]
        );
      }
    } catch (err) {
      console.warn(`[Notebook Asset Cleanup Warning] docId=${docId}:`, err.message);
    }
  }
}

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
    RETURNING id, notebook_id, page_order, paper_template, strokes_json, text_blocks_json,
              background_doc_id, background_page_number, background_image_url, updated_at;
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
  const assetRes = await query(
    `SELECT DISTINCT p.background_doc_id
     FROM notebook_pages p
     JOIN notebooks n ON n.id = p.notebook_id
     WHERE n.id = $1 AND n.user_id = $2 AND p.background_doc_id IS NOT NULL;`,
    [id, userId]
  );
  const candidateDocIds = assetRes.rows.map((r) => r.background_doc_id).filter(Boolean);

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

  await cleanupOrphanedNotebookAssets(candidateDocIds, userId);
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
    `SELECT p.id, p.notebook_id, p.page_order, p.paper_template, p.strokes_json, p.text_blocks_json,
            p.background_doc_id, p.background_page_number, p.background_image_url, p.updated_at,
            d.original_filename AS background_doc_filename,
            d.file_extension AS background_doc_extension,
            d.mime_type AS background_doc_mime_type
     FROM notebook_pages p
     LEFT JOIN documents d ON d.id = p.background_doc_id
     WHERE p.notebook_id = $1
     ORDER BY p.page_order ASC, p.updated_at ASC;`,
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
     RETURNING id, notebook_id, page_order, paper_template, strokes_json, text_blocks_json,
               background_doc_id, background_page_number, background_image_url, updated_at;`,
    [pageId, notebookId, nextOrder, tpl]
  );

  await query('UPDATE notebooks SET updated_at = NOW() WHERE id = $1;', [notebookId]);
  return pageRes.rows[0];
}

export async function updateNotebookPage({
  pageId,
  userId,
  paperTemplate,
  strokesJson,
  textBlocksJson,
  backgroundDocId,
  backgroundPageNumber,
  backgroundImageUrl,
}) {
  const checkRes = await query(
    `SELECT p.id, p.notebook_id, p.paper_template, p.strokes_json, p.text_blocks_json,
            p.background_doc_id, p.background_page_number, p.background_image_url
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
  const nextBgDocId = backgroundDocId !== undefined ? (backgroundDocId || null) : existing.background_doc_id;
  const nextBgPageNum = backgroundPageNumber !== undefined
    ? (backgroundPageNumber ? Number(backgroundPageNumber) : null)
    : existing.background_page_number;
  const nextBgImageUrl = backgroundImageUrl !== undefined ? (backgroundImageUrl || null) : existing.background_image_url;

  const res = await query(
    `UPDATE notebook_pages
     SET paper_template = $1,
         strokes_json = $2::jsonb,
         text_blocks_json = $3::jsonb,
         background_doc_id = $4,
         background_page_number = $5,
         background_image_url = $6,
         updated_at = NOW()
     WHERE id = $7
     RETURNING id, notebook_id, page_order, paper_template, strokes_json, text_blocks_json,
               background_doc_id, background_page_number, background_image_url, updated_at;`,
    [nextTemplate, JSON.stringify(nextStrokes), JSON.stringify(nextTextBlocks), nextBgDocId, nextBgPageNum, nextBgImageUrl, pageId]
  );

  await query('UPDATE notebooks SET updated_at = NOW() WHERE id = $1;', [existing.notebook_id]);
  return res.rows[0];
}

export async function deleteNotebookPage({ pageId, userId }) {
  const checkRes = await query(
    `SELECT p.id, p.notebook_id, p.background_doc_id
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
  const bgDocId = checkRes.rows[0].background_doc_id;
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
  if (bgDocId) {
    await cleanupOrphanedNotebookAssets([bgDocId], userId);
  }
  return { deletedPageId: pageId, notebookId };
}

/**
 * 將已上傳講義／PDF 匯入至筆記本（支援逐頁建立底圖分頁或插入當前畫布卡片）
 */
export async function importDocumentToNotebook({
  notebookId,
  userId,
  documentId,
  pageNumbers = [],
  insertMode = 'pages',
  targetPageId = null,
}) {
  if (!documentId) {
    const err = new Error('請指定要匯入的講義 ID');
    err.code = 'DOCUMENT_ID_REQUIRED';
    err.status = 400;
    throw err;
  }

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

  const docRes = await query(
    `SELECT id, original_filename, file_extension, mime_type, page_count
     FROM documents
     WHERE id = $1 AND user_id = $2;`,
    [documentId, userId]
  );
  if (docRes.rowCount === 0) {
    const err = new Error('查無此講義或您無權限存取');
    err.code = 'DOCUMENT_NOT_FOUND';
    err.status = 404;
    throw err;
  }

  const doc = docRes.rows[0];
  const ext = (doc.file_extension || '').toLowerCase();
  const mime = (doc.mime_type || '').toLowerCase();
  const isImage = ['.png', '.jpg', '.jpeg', '.webp'].includes(ext) || mime.startsWith('image/');
  const imageUrl = isImage ? `/api/documents/${doc.id}/preview` : null;

  let normalizedPages = Array.isArray(pageNumbers)
    ? Array.from(new Set(pageNumbers.map((n) => parseInt(n, 10)).filter((n) => Number.isFinite(n) && n >= 1)))
    : [];

  if (normalizedPages.length === 0) {
    const total = Math.max(1, Number(doc.page_count) || 1);
    normalizedPages = Array.from({ length: total }, (_, idx) => idx + 1);
  }

  if (insertMode === 'canvas_card') {
    let pageRow = null;
    if (targetPageId) {
      const pRes = await query(
        `SELECT id, notebook_id, page_order, paper_template, strokes_json, text_blocks_json,
                background_doc_id, background_page_number, background_image_url
         FROM notebook_pages
         WHERE id = $1 AND notebook_id = $2;`,
        [targetPageId, notebookId]
      );
      pageRow = pRes.rows[0] || null;
    }
    if (!pageRow) {
      const latestRes = await query(
        `SELECT id, notebook_id, page_order, paper_template, strokes_json, text_blocks_json,
                background_doc_id, background_page_number, background_image_url
         FROM notebook_pages
         WHERE notebook_id = $1
         ORDER BY page_order DESC
         LIMIT 1;`,
        [notebookId]
      );
      pageRow = latestRes.rows[0] || null;
    }
    if (!pageRow) {
      pageRow = await createNotebookPage({ notebookId, userId, paperTemplate: nbRes.rows[0].paper_template });
    }

    const focusPage = normalizedPages[0] || 1;
    const chunkRes = await query(
      `SELECT content
       FROM document_chunks
       WHERE document_id = $1 AND user_id = $2
         AND (page_number = $3 OR page_number IS NULL)
       ORDER BY chunk_index ASC
       LIMIT 2;`,
      [doc.id, userId, focusPage]
    );
    const snippet = chunkRes.rows.map((r) => r.content).join('\n\n').slice(0, 400);

    const existingBlocks = Array.isArray(pageRow.text_blocks_json) ? pageRow.text_blocks_json : [];
    const newCard = {
      id: `doc_card_${Date.now()}`,
      type: 'doc_card',
      documentId: doc.id,
      filename: doc.original_filename,
      fileExtension: doc.file_extension,
      mimeType: doc.mime_type,
      pageNumber: focusPage,
      x: 56 + (existingBlocks.length % 3) * 30,
      y: 64 + (existingBlocks.length % 3) * 40,
      width: 360,
      content: snippet || `📄 ${doc.original_filename}（第 ${focusPage} 頁）`,
    };

    const updatedPage = await updateNotebookPage({
      pageId: pageRow.id,
      userId,
      textBlocksJson: [...existingBlocks, newCard],
    });

    return {
      insertMode: 'canvas_card',
      page: updatedPage,
    };
  }

  // insertMode === 'pages': 若筆記本目前僅有 1 張未使用的空白首頁，直接覆蓋該頁以免殘留空白頁
  const existingPagesRes = await query(
    `SELECT id, page_order, strokes_json, text_blocks_json, background_doc_id, background_image_url
     FROM notebook_pages
     WHERE notebook_id = $1
     ORDER BY page_order ASC;`,
    [notebookId]
  );

  const createdPages = [];
  let startIndex = 0;

  if (existingPagesRes.rowCount === 1 && existingPagesRes.rows?.[0]) {
    const first = existingPagesRes.rows[0];
    const hasStrokes = Array.isArray(first.strokes_json) && first.strokes_json.length > 0;
    const hasBlocks = Array.isArray(first.text_blocks_json) && first.text_blocks_json.length > 0;
    const isUnusedBlank = !first.background_doc_id && !first.background_image_url && !hasStrokes && !hasBlocks;

    if (isUnusedBlank && normalizedPages.length > 0) {
      const updateFirstRes = await query(
        `UPDATE notebook_pages
         SET paper_template = 'blank',
             background_doc_id = $1,
             background_page_number = $2,
             background_image_url = $3,
             updated_at = NOW()
         WHERE id = $4
         RETURNING id, notebook_id, page_order, paper_template, strokes_json, text_blocks_json,
                   background_doc_id, background_page_number, background_image_url, updated_at;`,
        [doc.id, normalizedPages[0], imageUrl, first.id]
      );
      createdPages.push({
        ...updateFirstRes.rows[0],
        background_doc_filename: doc.original_filename,
        background_doc_extension: doc.file_extension,
        background_doc_mime_type: doc.mime_type,
      });
      startIndex = 1;
    }
  }

  let nextOrder = existingPagesRes.rowCount > 0
    ? Math.max(...existingPagesRes.rows.map((r) => Number(r.page_order) || 0)) + 1
    : 1;

  for (let i = startIndex; i < normalizedPages.length; i += 1) {
    const pNum = normalizedPages[i];
    const newPageId = uuidv4();
    const insertRes = await query(
      `INSERT INTO notebook_pages (
         id, notebook_id, page_order, paper_template, strokes_json, text_blocks_json,
         background_doc_id, background_page_number, background_image_url
       )
       VALUES ($1, $2, $3, 'blank', '[]'::jsonb, '[]'::jsonb, $4, $5, $6)
       RETURNING id, notebook_id, page_order, paper_template, strokes_json, text_blocks_json,
                 background_doc_id, background_page_number, background_image_url, updated_at;`,
      [newPageId, notebookId, nextOrder++, doc.id, pNum, imageUrl]
    );
    createdPages.push({
      ...insertRes.rows[0],
      background_doc_filename: doc.original_filename,
      background_doc_extension: doc.file_extension,
      background_doc_mime_type: doc.mime_type,
    });
  }

  await query('UPDATE notebooks SET updated_at = NOW() WHERE id = $1;', [notebookId]);

  return {
    insertMode: 'pages',
    createdPages,
  };
}
