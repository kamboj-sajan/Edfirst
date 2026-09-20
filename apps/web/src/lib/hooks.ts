'use client';

/**
 * Server-state hooks.
 *
 * Every screen reads through these so caching, invalidation and error handling
 * behave the same everywhere.
 */
import {
  useMutation, useQuery, useQueryClient, type UseQueryOptions,
} from '@tanstack/react-query';
import { api, tokenStore, type ApiError } from './api';
import type {
  AnalyticsLectureResponse, AttemptResultResponse, AttemptStartResponse, CourseDetail,
  CourseSummary, DashboardResponse, ExtractionResponse, GoalView, LectureDetail,
  MeResponse, Notification, ProctoringReviewRow, PublicConfig, SessionResponse,
  SourceResponse, TutorAskResponse, UserProfile,
} from './types';

export const keys = {
  config: ['config'] as const,
  me: ['me'] as const,
  dashboard: ['dashboard'] as const,
  courses: ['courses'] as const,
  course: (id: string) => ['course', id] as const,
  lecture: (id: string) => ['lecture', id] as const,
  source: (id: string) => ['source', id] as const,
  extraction: (id: string) => ['extraction', id] as const,
  notes: (id: string, lang?: string) => ['notes', id, lang ?? 'source'] as const,
  status: (id: string) => ['status', id] as const,
  quizMeta: (id: string) => ['quiz-meta', id] as const,
  attempt: (id: string) => ['attempt', id] as const,
  attempts: (lectureId?: string) => ['attempts', lectureId ?? 'all'] as const,
  goals: ['goals'] as const,
  goal: (id: string) => ['goal', id] as const,
  goalPreview: (courseId: string) => ['goal-preview', courseId] as const,
  leaderboard: (scope: string, period: string, courseId?: string) =>
    ['leaderboard', scope, period, courseId ?? 'global'] as const,
  points: ['points'] as const,
  streak: ['streak'] as const,
  notifications: ['notifications'] as const,
  peer: (lectureId: string) => ['peer', lectureId] as const,
  moderation: (courseId: string) => ['moderation', courseId] as const,
  analyticsCourse: (courseId: string) => ['analytics-course', courseId] as const,
  analyticsLecture: (lectureId: string, from?: string, to?: string) =>
    ['analytics-lecture', lectureId, from ?? '', to ?? ''] as const,
  insights: (courseId: string) => ['insights', courseId] as const,
  reviews: (courseId: string) => ['reviews', courseId] as const,
  proctoringReview: (courseId: string) => ['proctoring-review', courseId] as const,
  proctoringDisclosure: (courseId?: string) => ['proctoring-disclosure', courseId ?? ''] as const,
  adminJobs: ['admin-jobs'] as const,
  adminSettings: ['admin-settings'] as const,
  adminUsers: ['admin-users'] as const,
  tutorConversations: ['tutor-conversations'] as const,
  tutorConversation: (id: string) => ['tutor-conversation', id] as const,
  suggestions: (lectureId?: string) => ['suggestions', lectureId ?? ''] as const,
};

type Queryish<T> = Omit<UseQueryOptions<T, ApiError, T, readonly unknown[]>, 'queryKey' | 'queryFn'>;

/* ----------------------------------------------------------- session */

export const useConfig = () =>
  useQuery({
    queryKey: keys.config,
    queryFn: () => api.get<PublicConfig>('/config'),
    staleTime: 5 * 60_000,
  });

export const useMe = (options?: Queryish<MeResponse>) =>
  useQuery({
    queryKey: keys.me,
    queryFn: () => api.get<MeResponse>('/v1/auth/me'),
    retry: false,
    ...options,
  });

export function useSignIn() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { email: string; password: string }) =>
      api.post<SessionResponse>('/v1/auth/signin', input),
    onSuccess: (data) => {
      if (data.session?.token) tokenStore.set(data.session.token);
      client.invalidateQueries();
    },
  });
}

export function useSignUp() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { email: string; password: string; displayName: string; role?: string }) =>
      api.post<SessionResponse>('/v1/auth/signup', input),
    onSuccess: (data) => {
      if (data.session?.token) tokenStore.set(data.session.token);
      client.invalidateQueries();
    },
  });
}

export function useSignOut() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => api.post('/v1/auth/signout'),
    onSuccess: () => {
      tokenStore.clear();
      client.clear();
    },
  });
}

export function useUpdateProfile() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: Partial<UserProfile>) => api.patch<{ profile: UserProfile }>('/v1/auth/profile', input),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: keys.me });
      client.invalidateQueries({ queryKey: keys.dashboard });
    },
  });
}

export function useOnboarding() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { displayName: string; preferredLanguage: string; timezone: string; interests: string[] }) =>
      api.post<{ profile: UserProfile }>('/v1/auth/onboarding', input),
    onSuccess: () => client.invalidateQueries(),
  });
}

export function useCheckIn() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<{ points: number; alreadyCheckedIn: boolean; total: number }>('/v1/auth/check-in'),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: keys.dashboard });
      client.invalidateQueries({ queryKey: keys.me });
    },
  });
}

/* ----------------------------------------------------------- courses */

export const useDashboard = () =>
  useQuery({ queryKey: keys.dashboard, queryFn: () => api.get<DashboardResponse>('/v1/progress/dashboard') });

export const useCourses = () =>
  useQuery({
    queryKey: keys.courses,
    queryFn: async () => (await api.get<{ courses: CourseSummary[] }>('/v1/courses')).courses,
  });

export const useCourse = (courseId: string, enabled = true) =>
  useQuery({
    queryKey: keys.course(courseId),
    queryFn: () => api.get<CourseDetail>(`/v1/courses/${courseId}`),
    enabled: enabled && !!courseId,
  });

export function useCreateCourse() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: Record<string, unknown>) => api.post<{ course: { courseId: string } }>('/v1/courses', input),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.courses }),
  });
}

export function useEnroll() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (courseId: string) => api.post('/v1/courses/enroll', { courseId }),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.courses }),
  });
}

/* ---------------------------------------------------------- lectures */

export const useLecture = (lectureId: string) =>
  useQuery({
    queryKey: keys.lecture(lectureId),
    queryFn: () => api.get<LectureDetail>(`/v1/lectures/${lectureId}`),
    enabled: !!lectureId,
  });

export const useSource = (lectureId: string, enabled = true) =>
  useQuery({
    queryKey: keys.source(lectureId),
    queryFn: () => api.get<SourceResponse>(`/v1/lectures/${lectureId}/source`),
    enabled: enabled && !!lectureId,
    // Signed URLs expire; refresh before they do.
    staleTime: 10 * 60_000,
  });

export const useExtraction = (lectureId: string, enabled = true) =>
  useQuery({
    queryKey: keys.extraction(lectureId),
    queryFn: () => api.get<ExtractionResponse>(`/v1/lectures/${lectureId}/extraction`),
    enabled: enabled && !!lectureId,
    retry: false,
  });

/** Polls while processing is in flight, then stops. */
export const useProcessingStatus = (lectureId: string, active: boolean) =>
  useQuery({
    queryKey: keys.status(lectureId),
    queryFn: () => api.get<{
      job: import('./types').ProcessingJob;
      lecture: import('./types').Lecture;
      retryableStages: string[];
      available: { outline: boolean; notes: boolean; quiz: boolean };
    }>(`/v1/uploads/${lectureId}/status`),
    enabled: !!lectureId,
    refetchInterval: active ? 2500 : false,
  });

export function useRetryStage(lectureId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (stage: string) => api.post(`/v1/uploads/${lectureId}/retry`, { stage }),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: keys.status(lectureId) });
      client.invalidateQueries({ queryKey: keys.lecture(lectureId) });
    },
  });
}

export function useSaveNotes(lectureId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: Record<string, unknown>) => api.put(`/v1/lectures/${lectureId}/notes`, input),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.lecture(lectureId) }),
  });
}

export function useSaveOutline(lectureId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (sections: unknown[]) => api.put(`/v1/lectures/${lectureId}/outline`, { sections }),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.lecture(lectureId) }),
  });
}

export function useAnnotate(lectureId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { sectionId: string; kind: 'bookmark' | 'note'; body?: string }) =>
      api.post(`/v1/lectures/${lectureId}/annotations`, { lectureId, ...input }),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.lecture(lectureId) }),
  });
}

/* ------------------------------------------------------------- tutor */

export function useAskTutor() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { courseId: string; lectureId?: string; conversationId?: string; message: string; language?: string }) =>
      api.post<TutorAskResponse>('/v1/tutor/ask', input),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.dashboard }),
  });
}

export const useSuggestions = (lectureId?: string) =>
  useQuery({
    queryKey: keys.suggestions(lectureId),
    queryFn: async () =>
      (await api.get<{ suggestions: string[] }>(
        `/v1/tutor/suggestions${lectureId ? `?lectureId=${lectureId}` : ''}`,
      )).suggestions,
  });

/* -------------------------------------------------------------- quiz */

export const useQuizMeta = (lectureId: string) =>
  useQuery({
    queryKey: keys.quizMeta(lectureId),
    queryFn: () => api.get<{
      quizId: string; version: number; questionCount: number; topics: string[];
      proctoring: { policy: 'required' | 'optional' | 'disabled'; appliesTo: string };
    }>(`/v1/quiz/lecture/${lectureId}`),
    enabled: !!lectureId,
    retry: false,
  });

export const useStartAttempt = () =>
  useMutation({
    mutationFn: (input: { quizId: string; mode: 'practice' | 'qualifying'; goalId?: string; proctoringSessionId?: string }) =>
      api.post<AttemptStartResponse>('/v1/quiz/attempts', input),
  });

export const useSaveAttempt = (attemptId: string) =>
  useMutation({
    mutationFn: (responses: unknown[]) => api.put(`/v1/quiz/attempts/${attemptId}`, { responses }),
  });

export function useSubmitAttempt(attemptId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { submissionId: string; responses: unknown[] }) =>
      api.post<AttemptResultResponse>(`/v1/quiz/attempts/${attemptId}/submit`, input),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: keys.dashboard });
      client.invalidateQueries({ queryKey: keys.goals });
    },
  });
}

export const useAttempt = (attemptId: string) =>
  useQuery({
    queryKey: keys.attempt(attemptId),
    queryFn: () => api.get<AttemptResultResponse>(`/v1/quiz/attempts/${attemptId}`),
    enabled: !!attemptId,
  });

export const useAttempts = (lectureId?: string) =>
  useQuery({
    queryKey: keys.attempts(lectureId),
    queryFn: async () =>
      (await api.get<{ attempts: import('./types').Attempt[] }>(
        `/v1/quiz/attempts${lectureId ? `?lectureId=${lectureId}` : ''}`,
      )).attempts,
  });

/* ------------------------------------------------------------- goals */

export const useGoals = () =>
  useQuery({
    queryKey: keys.goals,
    queryFn: async () => (await api.get<{ goals: GoalView[] }>('/v1/goals')).goals,
  });

export const useGoal = (goalId: string) =>
  useQuery({
    queryKey: keys.goal(goalId),
    queryFn: () => api.get<GoalView>(`/v1/goals/${goalId}`),
    enabled: !!goalId,
  });

export const useGoalPreview = (courseId: string) =>
  useQuery({
    queryKey: keys.goalPreview(courseId),
    queryFn: () => api.get<{
      course: import('./types').Course;
      lectures: { lectureId: string; title: string; sourceType: string }[];
      terms: Record<string, unknown>;
    }>(`/v1/goals/preview?courseId=${courseId}`),
    enabled: !!courseId,
  });

export function useCreateGoal() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: Record<string, unknown>) =>
      api.post<{ goal: GoalView; transaction?: Record<string, unknown>; simulated: boolean }>('/v1/goals', input),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.goals }),
  });
}

export function useSettleGoal(goalId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (idempotencyKey: string) =>
      api.post<{
        goal: GoalView; evaluation: GoalView['evaluation'];
        txHash?: string; simulated?: boolean; explorerUrl?: string;
      }>(`/v1/goals/${goalId}/settle`, { idempotencyKey }),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: keys.goal(goalId) });
      client.invalidateQueries({ queryKey: keys.goals });
    },
  });
}

/* ------------------------------------------------------ gamification */

export const useLeaderboard = (scope: 'global' | 'course', period: 'weekly' | 'all_time', courseId?: string) =>
  useQuery({
    queryKey: keys.leaderboard(scope, period, courseId),
    queryFn: () => api.get<{
      snapshot?: import('./types').LeaderboardSnapshot;
      you?: import('./types').LeaderboardEntry;
      computedAt?: string;
      recomputeIntervalMinutes: number;
      tieBreakRule: string;
    }>(`/v1/gamification/leaderboard?scope=${scope}&period=${period}${courseId ? `&courseId=${courseId}` : ''}`),
  });

export const usePoints = () =>
  useQuery({
    queryKey: keys.points,
    queryFn: () => api.get<{
      total: number;
      events: import('./types').PointsEvent[];
      rules: { id: string; points: number; label: string; scope: string }[];
    }>('/v1/gamification/points'),
  });

export const useStreak = () =>
  useQuery({
    queryKey: keys.streak,
    queryFn: () => api.get<{
      current: number; longest: number; lastQualifyingLocalDate?: string;
      timezone: string; rule: string;
    }>('/v1/gamification/streak'),
  });

/* ------------------------------------------------------ peer & notify */

export const usePeerExplanations = (lectureId: string) =>
  useQuery({
    queryKey: keys.peer(lectureId),
    queryFn: async () => (await api.get<{
      explanations: (import('./types').PeerExplanation & { author?: string; mine?: boolean })[];
    }>(`/v1/peer/lecture/${lectureId}`)).explanations,
    enabled: !!lectureId,
  });

export const useModerationQueue = (courseId: string) =>
  useQuery({
    queryKey: keys.moderation(courseId),
    queryFn: async () => (await api.get<{
      explanations: (import('./types').PeerExplanation & { author: string; playbackUrl?: string })[];
    }>(`/v1/peer/moderation/queue?courseId=${courseId}`)).explanations,
    enabled: !!courseId,
  });

export function useModeratePeer(courseId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { explanationId: string; status: 'approved' | 'rejected'; feedback?: string }) =>
      api.post(`/v1/peer/${input.explanationId}/moderate`, { status: input.status, feedback: input.feedback }),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.moderation(courseId) }),
  });
}

export const useNotifications = () =>
  useQuery({
    queryKey: keys.notifications,
    queryFn: () => api.get<{ notifications: Notification[]; unread: number }>('/v1/notifications'),
    refetchInterval: 60_000,
  });

export function useMarkNotificationsRead() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[]) => api.post('/v1/notifications/read', { ids }),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.notifications }),
  });
}

/* --------------------------------------------------------- analytics */

export const useCourseAnalytics = (courseId: string) =>
  useQuery({
    queryKey: keys.analyticsCourse(courseId),
    queryFn: () => api.get<{
      course: import('./types').Course;
      lectures: {
        lectureId: string; title: string; sourceType: string; status: string;
        engagement?: { distinctStudents: number; eventCount: number; computedAt: string };
        hardestQuestion?: { questionId: string; text: string; failRatePct: number; attempts: number };
        questionsComputedAt?: string;
      }[];
      recomputeIntervalMinutes: number;
      note: string;
    }>(`/v1/analytics/course/${courseId}`),
    enabled: !!courseId,
  });

export const useLectureAnalytics = (lectureId: string, from?: string, to?: string) =>
  useQuery({
    queryKey: keys.analyticsLecture(lectureId, from, to),
    queryFn: () => {
      const params = new URLSearchParams();
      if (from) params.set('from', from);
      if (to) params.set('to', to);
      const suffix = params.toString() ? `?${params.toString()}` : '';
      return api.get<AnalyticsLectureResponse>(`/v1/analytics/lecture/${lectureId}${suffix}`);
    },
    enabled: !!lectureId,
  });

export function useRecomputeAnalytics(lectureId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => api.post(`/v1/analytics/lecture/${lectureId}/recompute`),
    onSuccess: () => client.invalidateQueries({ queryKey: ['analytics-lecture', lectureId] }),
  });
}

export const useInsights = (courseId: string) =>
  useQuery({
    queryKey: keys.insights(courseId),
    queryFn: () => api.get<{
      insights: {
        lecture: { lectureId: string; title: string };
        clusters: import('./types').ConfusionCluster[];
      }[];
      minDistinctStudents: number;
      windowDays: number;
    }>(`/v1/analytics/insights/course/${courseId}`),
    enabled: !!courseId,
  });

export function useApproveClarification(lectureId: string, courseId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { clusterId: string; body: string; publish: boolean }) =>
      api.post(`/v1/analytics/insights/${lectureId}/approve`, input),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.insights(courseId) }),
  });
}

export const usePendingReviews = (courseId: string) =>
  useQuery({
    queryKey: keys.reviews(courseId),
    queryFn: () => api.get<{ pending: Record<string, unknown>[] }>(`/v1/analytics/reviews/${courseId}`),
    enabled: !!courseId,
    retry: false,
  });

/* -------------------------------------------------------- proctoring */

export const useProctoringDisclosure = (courseId?: string) =>
  useQuery({
    queryKey: keys.proctoringDisclosure(courseId),
    queryFn: () => api.get<{
      text: string; retentionDays: number; policyVersion: string;
      policy: 'required' | 'optional' | 'disabled'; neverUsedFor: string[];
    }>(`/v1/proctoring/disclosure${courseId ? `?courseId=${courseId}` : ''}`),
  });

export const useProctoringReviewList = (courseId: string) =>
  useQuery({
    queryKey: keys.proctoringReview(courseId),
    queryFn: () => api.get<{ sessions: ProctoringReviewRow[]; retentionDays: number }>(
      `/v1/proctoring/review/${courseId}`,
    ),
    enabled: !!courseId,
  });

export function useReviewProctoring(courseId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { sessionId: string; outcome: 'no_concern' | 'concern' | 'inconclusive'; note?: string }) =>
      api.post(`/v1/proctoring/review/session/${input.sessionId}`, { outcome: input.outcome, note: input.note }),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.proctoringReview(courseId) }),
  });
}

/* ------------------------------------------------------------- admin */

export const useAdminJobs = () =>
  useQuery({
    queryKey: keys.adminJobs,
    queryFn: () => api.get<{
      failed: Record<string, unknown>[];
      partial: Record<string, unknown>[];
      running: Record<string, unknown>[];
    }>('/v1/admin/jobs'),
    refetchInterval: 15_000,
  });

export const useAdminSettings = () =>
  useQuery({
    queryKey: keys.adminSettings,
    queryFn: () => api.get<{
      settings: { proctoringPolicy: string; registrationOpen: boolean; maintenanceNote?: string; updatedAt: string };
      proctoringDefaults: { retentionDays: number; policyVersion: string; visionSignalsEnabled: boolean };
    }>('/v1/admin/settings'),
  });

export function useSaveAdminSettings() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: Record<string, unknown>) => api.put('/v1/admin/settings', input),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.adminSettings }),
  });
}

export const useAdminUsers = () =>
  useQuery({
    queryKey: keys.adminUsers,
    queryFn: async () => (await api.get<{ users: Record<string, unknown>[] }>('/v1/admin/users')).users,
  });

/* --------------------------------------------------------- content */

export const useTranslate = () =>
  useMutation({
    mutationFn: (input: { kind: 'notes' | 'quiz' | 'outline'; lectureId: string; targetLanguage: string }) =>
      api.post<{ payload: unknown; cached: boolean; origin: { mode: string; provider: string } }>(
        '/v1/content/translate', input,
      ),
  });

export const useAudio = () =>
  useMutation({
    mutationFn: (input: { lectureId: string; language?: string; voice?: string }) =>
      api.post<{
        audio: { url: string; durationSec?: number; marks: { sectionId: string; startSec: number }[]; voice: string };
        simulated: boolean;
        provider: string;
      }>('/v1/content/audio', input),
  });
