/**
 * Courses, enrollment and lecture listing.
 */
import { Router } from 'express';
import {
  createCourseSchema, enrollSchema, newId, updateCourseSchema, type Course,
} from '@edfirst/core';
import { body, param, forbidden, handler, notFound, rateLimit, requireAuth, validate } from '../middleware.js';
import { repositories } from '../repos/index.js';
import {
  listVisibleCourses, requireCourseRead, requireCourseWrite, requireInstructor,
} from '../services/access.js';

export function courseRoutes(): Router {
  const router = Router();
  const repos = repositories();

  router.get('/', requireAuth, handler(async (req, res) => {
    const courses = await listVisibleCourses(req.principal!);
    const withCounts = await Promise.all(courses.map(async (course) => {
      const lectures = await repos.listLectures(course.courseId);
      const progress = await repos.listProgress(req.principal!.userId);
      const completed = progress.filter((p) => p.courseId === course.courseId && p.completedAt).length;
      const lastActivity = progress
        .filter((p) => p.courseId === course.courseId)
        .map((p) => p.updatedAt)
        .sort()
        .pop();
      return {
        ...course,
        lectureCount: lectures.length,
        readyCount: lectures.filter((l) => l.status === 'ready').length,
        completedCount: completed,
        completionPct: lectures.length ? Math.round((completed / lectures.length) * 100) : 0,
        lastActivityAt: lastActivity,
      };
    }));
    res.json({ courses: withCounts });
  }));

  router.post('/', requireAuth, rateLimit('default'), validate(createCourseSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof createCourseSchema>>(req);
    const principal = req.principal!;

    // A student may only create a personal course; instructors own real ones.
    const personal = principal.role === 'student' ? true : input.personal;
    if (principal.role === 'student' && input.visibility !== 'private') {
      throw forbidden('Personal courses are private. Ask an instructor to publish shared material.');
    }

    const course: Course = {
      courseId: newId('crs'),
      title: input.title,
      description: input.description,
      ownerId: principal.userId,
      visibility: personal ? 'private' : input.visibility,
      language: input.language,
      proctoringPolicy: input.proctoringPolicy ?? 'optional',
      personal,
      tags: input.tags,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await repos.saveCourse(course);
    await repos.saveEnrollment({
      courseId: course.courseId, userId: principal.userId,
      role: principal.role === 'student' ? 'student' : 'instructor',
      joinedAt: new Date().toISOString(),
    });
    res.status(201).json({ course });
  }));

  router.get('/:courseId', requireAuth, handler(async (req, res) => {
    const { course, enrollments } = await requireCourseRead(req.principal!, param(req, 'courseId'));
    const lectures = await repos.listLectures(course.courseId);
    const progress = await repos.listProgress(req.principal!.userId);
    const byLecture = new Map(progress.map((p) => [p.lectureId, p]));

    res.json({
      course,
      enrolled: enrollments.some((e) => e.userId === req.principal!.userId),
      isInstructor: course.ownerId === req.principal!.userId || req.principal!.role === 'admin'
        || enrollments.some((e) => e.userId === req.principal!.userId && e.role === 'instructor'),
      memberCount: enrollments.length,
      lectures: lectures.map((l) => ({
        ...l,
        progress: byLecture.get(l.lectureId),
      })),
    });
  }));

  router.patch('/:courseId', requireAuth, validate(updateCourseSchema), handler(async (req, res) => {
    const { course } = await requireCourseWrite(req.principal!, param(req, 'courseId'));
    const input = body<import('zod').infer<typeof updateCourseSchema>>(req);
    const next: Course = { ...course, ...input, updatedAt: new Date().toISOString() };
    await repos.saveCourse(next);
    res.json({ course: next });
  }));

  router.delete('/:courseId', requireAuth, handler(async (req, res) => {
    const { course } = await requireCourseWrite(req.principal!, param(req, 'courseId'));
    const lectures = await repos.listLectures(course.courseId);
    // Deleting a course removes its lectures, their source artifacts and their
    // retrieval records, so nothing outlives the material it came from.
    for (const lecture of lectures) {
      await repos.deleteLecture(lecture);
    }
    await repos.store.delete(`COURSE#${course.courseId}`, 'META');
    res.json({ deleted: true, lecturesRemoved: lectures.length });
  }));

  router.post('/enroll', requireAuth, validate(enrollSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof enrollSchema>>(req);
    const course = await repos.getCourse(input.courseId);
    if (!course) throw notFound('That course does not exist.');
    if (course.visibility === 'private') throw notFound('That course does not exist.');

    await repos.saveEnrollment({
      courseId: course.courseId, userId: req.principal!.userId,
      role: 'student', joinedAt: new Date().toISOString(),
    });
    res.json({ enrolled: true, course });
  }));

  router.delete('/:courseId/enroll', requireAuth, handler(async (req, res) => {
    await repos.removeEnrollment(param(req, 'courseId'), req.principal!.userId);
    res.json({ enrolled: false });
  }));

  router.get('/:courseId/members', requireAuth, handler(async (req, res) => {
    const { enrollments } = await requireInstructor(req.principal!, param(req, 'courseId'));
    const members = await Promise.all(enrollments.map(async (e) => {
      const profile = await repos.getUser(e.userId);
      return {
        userId: e.userId,
        displayName: profile?.displayName ?? 'Learner',
        role: e.role,
        joinedAt: e.joinedAt,
      };
    }));
    res.json({ members });
  }));

  /** Public catalogue: anything joinable without an invitation. */
  router.get('/discover/list', requireAuth, handler(async (_req, res) => {
    const courses = await repos.listPublicCourses();
    res.json({ courses });
  }));

  return router;
}
