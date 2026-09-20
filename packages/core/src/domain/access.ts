/**
 * Authorization rules.
 *
 * Enforced on the server for every resource operation. Identity always comes
 * from the verified token, never from a user id in a request body.
 */
import type { Course, Enrollment, Lecture, Role, UserProfile } from '../types.js';

export interface Principal {
  userId: string;
  role: Role;
  email: string;
}

export const isAdmin = (p: Principal): boolean => p.role === 'admin';

export function ownsCourse(p: Principal, course: Course): boolean {
  return course.ownerId === p.userId;
}

export function isCourseInstructor(p: Principal, course: Course, enrollments: Enrollment[]): boolean {
  if (isAdmin(p)) return true;
  if (ownsCourse(p, course)) return true;
  return enrollments.some((e) => e.courseId === course.courseId && e.userId === p.userId && e.role === 'instructor');
}

export function isEnrolled(p: Principal, course: Course, enrollments: Enrollment[]): boolean {
  return enrollments.some((e) => e.courseId === course.courseId && e.userId === p.userId);
}

/** Read access to a course and its material. */
export function canReadCourse(p: Principal, course: Course, enrollments: Enrollment[]): boolean {
  if (isAdmin(p)) return true;
  if (ownsCourse(p, course)) return true;
  if (course.visibility === 'public') return true;
  if (course.visibility === 'enrolled') return isEnrolled(p, course, enrollments);
  return false; // private: owner and admins only
}

export function canWriteCourse(p: Principal, course: Course, enrollments: Enrollment[]): boolean {
  return isCourseInstructor(p, course, enrollments);
}

export function canUploadToCourse(p: Principal, course: Course, enrollments: Enrollment[]): boolean {
  if (isCourseInstructor(p, course, enrollments)) return true;
  // A student may upload into their own personal course only.
  return course.personal && course.ownerId === p.userId;
}

export function canReadLecture(
  p: Principal, lecture: Lecture, course: Course, enrollments: Enrollment[],
): boolean {
  if (isAdmin(p)) return true;
  if (lecture.createdBy === p.userId) return true;
  return canReadCourse(p, course, enrollments);
}

/** Only the owning instructor (or an admin) may see per-student analytics. */
export function canViewCourseAnalytics(p: Principal, course: Course, enrollments: Enrollment[]): boolean {
  return isCourseInstructor(p, course, enrollments);
}

export function canReviewProctoring(p: Principal, course: Course, enrollments: Enrollment[]): boolean {
  return isCourseInstructor(p, course, enrollments);
}

export function canModeratePeer(p: Principal, course: Course, enrollments: Enrollment[]): boolean {
  return isCourseInstructor(p, course, enrollments);
}

/** Courses whose shared material may be retrieved for this user's tutor. */
export function readableCourseIds(
  p: Principal, courses: Course[], enrollments: Enrollment[],
): string[] {
  return courses.filter((c) => canReadCourse(p, c, enrollments)).map((c) => c.courseId);
}

export function assertRole(p: Principal, roles: Role[]): void {
  if (!roles.includes(p.role)) {
    const err = new Error('forbidden') as Error & { status?: number };
    err.status = 403;
    throw err;
  }
}

export function principalFrom(profile: UserProfile): Principal {
  return { userId: profile.userId, role: profile.role, email: profile.email };
}
