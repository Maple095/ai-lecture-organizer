import { Router } from 'express';
import { requireAuth } from '../middlewares/auth.js';
import {
  listCourses,
  createCourse,
  updateCourse,
  deleteCourse,
} from '../services/courseService.js';
import { successResponse, errorResponse } from '../utils/response.js';

const router = Router();

router.use(requireAuth);

/**
 * @route GET /api/courses
 * @desc 取得目前登入使用者之所有課程資料夾
 */
router.get('/', async (req, res, next) => {
  try {
    const courses = await listCourses(req.user.id);
    return successResponse(res, { items: courses }, 200);
  } catch (err) {
    next(err);
  }
});

/**
 * @route POST /api/courses
 * @desc 建立新課程資料夾
 */
router.post('/', async (req, res, next) => {
  try {
    const { name, code, description, color } = req.body;
    const course = await createCourse({
      userId: req.user.id,
      name,
      code,
      description,
      color,
    });
    return successResponse(res, course, 201, '課程資料夾建立成功');
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
  }
});

/**
 * @route PATCH /api/courses/:id
 * @desc 更新課程資料夾資訊
 */
router.patch('/:id', async (req, res, next) => {
  try {
    const { name, code, description, color } = req.body;
    const updated = await updateCourse({
      id: req.params.id,
      userId: req.user.id,
      name,
      code,
      description,
      color,
    });
    return successResponse(res, updated, 200, '課程資料夾已更新');
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
  }
});

/**
 * @route DELETE /api/courses/:id
 * @desc 刪除課程資料夾（講義將自動移至未分類）
 */
router.delete('/:id', async (req, res, next) => {
  try {
    const result = await deleteCourse({
      id: req.params.id,
      userId: req.user.id,
    });
    return successResponse(res, result, 200, '課程資料夾已刪除，相關講義已移至未分類');
  } catch (err) {
    if (err.status) {
      return errorResponse(res, err.code, err.message, err.status);
    }
    next(err);
  }
});

export default router;
