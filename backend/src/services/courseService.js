import { query } from '../db/index.js';

const DEFAULT_COURSE_COLOR = '#2563eb';
const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

export function normalizeCourseColor(color) {
  if (typeof color === 'string' && HEX_COLOR_REGEX.test(color.trim())) {
    return color.trim().toLowerCase();
  }
  return DEFAULT_COURSE_COLOR;
}

/**
 * 查詢使用者所有課程資料夾與各課程講義數量 (嚴格多租戶隔離)
 * @param {string} userId
 * @returns {Promise<Array>}
 */
export async function listCourses(userId) {
  const sql = `
    SELECT c.id, c.user_id, c.name, c.code, c.description, c.color,
           c.created_at, c.updated_at,
           COUNT(d.id)::int AS document_count
    FROM courses c
    LEFT JOIN documents d
      ON d.course_id = c.id
     AND d.user_id = c.user_id
     AND (d.is_notebook_asset IS FALSE OR d.is_notebook_asset IS NULL)
    WHERE c.user_id = $1
    GROUP BY c.id
    ORDER BY c.created_at DESC, c.name ASC;
  `;
  const res = await query(sql, [userId]);
  return res.rows;
}

/**
 * 建立新課程資料夾
 * @param {Object} params
 * @param {string} params.userId
 * @param {string} params.name
 * @param {string} [params.code]
 * @param {string} [params.description]
 * @param {string} [params.color]
 * @returns {Promise<Object>}
 */
export async function createCourse({ userId, name, code = null, description = null, color = DEFAULT_COURSE_COLOR }) {
  const cleanName = typeof name === 'string' ? name.trim() : '';
  if (!cleanName) {
    const err = new Error('請輸入課程名稱');
    err.code = 'INVALID_COURSE_NAME';
    err.status = 400;
    throw err;
  }

  if (cleanName.length > 255) {
    const err = new Error('課程名稱不得超過 255 個字元');
    err.code = 'COURSE_NAME_TOO_LONG';
    err.status = 400;
    throw err;
  }

  const cleanCode = typeof code === 'string' && code.trim() ? code.trim().slice(0, 50) : null;
  const cleanDesc = typeof description === 'string' && description.trim() ? description.trim() : null;
  const cleanColor = normalizeCourseColor(color);

  const sql = `
    INSERT INTO courses (user_id, name, code, description, color)
    VALUES ($1, $2, $3, $4, $5)
    RETURNING id, user_id, name, code, description, color, created_at, updated_at;
  `;
  const res = await query(sql, [userId, cleanName, cleanCode, cleanDesc, cleanColor]);
  return {
    ...res.rows[0],
    document_count: 0,
  };
}

/**
 * 更新課程資料夾
 * @param {Object} params
 * @returns {Promise<Object>}
 */
export async function updateCourse({ id, userId, name, code, description, color }) {
  const existingRes = await query(
    'SELECT id, name, code, description, color FROM courses WHERE id = $1 AND user_id = $2',
    [id, userId]
  );

  if (existingRes.rowCount === 0) {
    const err = new Error('查無此課程或您無權限修改');
    err.code = 'COURSE_NOT_FOUND';
    err.status = 404;
    throw err;
  }

  const current = existingRes.rows[0];
  let nextName = current.name;
  if (name !== undefined) {
    const cleanName = typeof name === 'string' ? name.trim() : '';
    if (!cleanName) {
      const err = new Error('課程名稱不可為空');
      err.code = 'INVALID_COURSE_NAME';
      err.status = 400;
      throw err;
    }
    nextName = cleanName.slice(0, 255);
  }

  const nextCode = code !== undefined
    ? (typeof code === 'string' && code.trim() ? code.trim().slice(0, 50) : null)
    : current.code;

  const nextDesc = description !== undefined
    ? (typeof description === 'string' && description.trim() ? description.trim() : null)
    : current.description;

  const nextColor = color !== undefined ? normalizeCourseColor(color) : current.color;

  const updateSql = `
    UPDATE courses
    SET name = $1, code = $2, description = $3, color = $4, updated_at = NOW()
    WHERE id = $5 AND user_id = $6
    RETURNING id, user_id, name, code, description, color, created_at, updated_at;
  `;
  const res = await query(updateSql, [nextName, nextCode, nextDesc, nextColor, id, userId]);
  return res.rows[0];
}

/**
 * 刪除課程資料夾，並將其底下講義移至未分類 (course_id = NULL)
 * @param {Object} params
 * @returns {Promise<{ id: string }>}
 */
export async function deleteCourse({ id, userId }) {
  const existingRes = await query(
    'SELECT id FROM courses WHERE id = $1 AND user_id = $2',
    [id, userId]
  );

  if (existingRes.rowCount === 0) {
    const err = new Error('查無此課程或您無權限刪除');
    err.code = 'COURSE_NOT_FOUND';
    err.status = 404;
    throw err;
  }

  // 將原屬於此課程的講義移至未分類
  await query(
    'UPDATE documents SET course_id = NULL, updated_at = NOW() WHERE course_id = $1 AND user_id = $2',
    [id, userId]
  );

  await query(
    'DELETE FROM courses WHERE id = $1 AND user_id = $2',
    [id, userId]
  );

  return { id };
}
