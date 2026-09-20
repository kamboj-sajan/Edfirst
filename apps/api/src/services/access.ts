/**
 * Authorization helpers used by the routes.
 *
 * Each returns the loaded resources so a route does not fetch them twice, and
 * throws the right HTTP error rather than returning a boolean a caller could
 * forget to check.
 */
import type { Course, Enrollment, Lecture, Principal } from '@edfirst/core';
import {
  canReadCourse, canReadLecture, canUploadToCourse, canViewCourseAnalytics,
  canWriteCourse, isCourseInstructor, readableCourseIds,
} from '@edfirst/core';
import { forbidden, notFound } from '../middleware.js';
import { repositories } from '../repos/index.js';

export interface CourseContext {
  course: Course;
  enrollments: Enrollment[];
}

async function load(courseId: string): Promise<CourseContext> {
  const repos = repositories();
  const course = await repos.getCourse(courseId);
  if (!course) throw notFound('That course does not exist.');
  const enrollments = await repos.listEnrollmentsByCourse(courseId);
  return { course, enrollments };
}

export async function requireCourseRead(p: Principal, courseId: string): Promise<CourseContext> {
  const ctx = await load(courseId);
  // A private course is reported as missing rather than forbidden, so its
  // existence is not disclosed to someone with no access to it.
  if (!canReadCourse(p, ctx.course, ctx.enrollments)) throw notFound('That course does not exist.');
  return ctx;
}

export async function requireCourseWrite(p: Principal, courseId: string): Promise<CourseContext> {
  const ctx = await load(courseId);
  if (!canReadCourse(p, ctx.course, ctx.enrollments)) throw notFound('That course does not exist.');
  if (!canWriteCourse(p, ctx.course, ctx.enrollments)) throw forbidden('Only this course’s instructors can change it.');
  return ctx;
}

export async function requireCourseUpload(p: Principal, courseId: string): Promise<CourseContext> {
  const ctx = await load(courseId);
  if (!canReadCourse(p, ctx.course, ctx.enrollments)) throw notFound('That course does not exist.');
  if (!canUploadToCourse(p, ctx.course, ctx.enrollments)) {
    throw forbidden('You cannot upload to this course. Create a personal course to upload your own material.');
  }
  return ctx;
}

export async function requireInstructor(p: Principal, courseId: string): Promise<CourseContext> {
  const ctx = await load(courseId);
  if (!isCourseInstructor(p, ctx.course, ctx.enrollments)) throw forbidden('That is only available to this course’s instructors.');
  return ctx;
}

export async function requireAnalytics(p: Principal, courseId: string): Promise<CourseContext> {
  const ctx = await load(courseId);
  if (!canViewCourseAnalytics(p, ctx.course, ctx.enrollments)) {
    throw forbidden('Course analytics are only visible to the instructors who own the course.');
  }
  return ctx;
}

export interface LectureContext extends CourseContext { lecture: Lecture }

export async function requireLectureRead(p: Principal, lectureId: string): Promise<LectureContext> {
  const repos = repositories();
  const lecture = await repos.getLecture(lectureId);
  if (!lecture) throw notFound('That lecture does not exist.');
  const ctx = await load(lecture.courseId);
  if (!canReadLecture(p, lecture, ctx.course, ctx.enrollments)) throw notFound('That lecture does not exist.');
  return { ...ctx, lecture };
}

export async function requireLectureWrite(p: Principal, lectureId: string): Promise<LectureContext> {
  const repos = repositories();
  const lecture = await repos.getLecture(lectureId);
  if (!lecture) throw notFound('That lecture does not exist.');
  const ctx = await load(lecture.courseId);
  if (!canWriteCourse(p, ctx.course, ctx.enrollments) && lecture.createdBy !== p.userId) {
    throw forbidden('Only this course’s instructors can change this lecture.');
  }
  return { ...ctx, lecture };
}

/** Every course whose shared material this user may retrieve. */
export async function readableCourses(p: Principal): Promise<string[]> {
  const repos = repositories();
  const enrollments = await repos.listEnrollmentsByUser(p.userId);
  const owned = await repos.listCoursesByOwner(p.userId);
  const publicCourses = await repos.listPublicCourses();

  const byId = new Map<string, Course>();
  for (const c of [...owned, ...publicCourses]) byId.set(c.courseId, c);
  for (const e of enrollments) {
    if (byId.has(e.courseId)) continue;
    const course = await repos.getCourse(e.courseId);
    if (course) byId.set(course.courseId, course);
  }
  return readableCourseIds(p, [...byId.values()], enrollments);
}

export async function listVisibleCourses(p: Principal): Promise<Course[]> {
  const ids = await readableCourses(p);
  const repos = repositories();
  const courses = await Promise.all(ids.map((id) => repos.getCourse(id)));
  return courses.filter((c): c is Course => !!c);
}
