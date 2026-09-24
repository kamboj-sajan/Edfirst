/**
 * The repository layer.
 *
 * Routes never touch the document store directly: they call a named method
 * here, which owns the key layout, the entity tag and the index projections.
 */
import path from 'node:path';
import type {
  Achievement, Annotation, Attempt, AuditEvent, ChainTransaction, Chunk,
  Clarification, ConfusionCluster, Course, EngagementEvent, Enrollment,
  ExtractionResult, Goal, LeaderboardSnapshot, Lecture, LectureHeatmap,
  LectureProgress, Notes, Notification, Outline, PeerExplanation, PointsEvent,
  ProcessingJob, ProctoringSession, QuestionAggregate, Quiz, SourceAsset,
  Streak, TranslationRecord, TutorConversation, TutorMessage, UserProfile,
  AudioAsset, ProctoringPolicy,
} from '@edfirst/core';
import { analyticsConfig } from '@edfirst/core';
import { config } from '../config.js';
import { K, SK } from './keys.js';
import { FileDocumentStore } from './fileStore.js';
import { PostgresDocumentStore } from './postgresStore.js';
import { ConditionFailedError, type DocumentStore, type StoredItem } from './store.js';

/** Strips the storage envelope so callers receive a clean domain object. */
function unwrap<T>(item: StoredItem | undefined): T | undefined {
  if (!item) return undefined;
  const { pk, sk, gsi1pk, gsi1sk, gsi2pk, gsi2sk, entity, ttl, _v, ...rest } =
    item as StoredItem & { _v?: number };
  void pk; void sk; void gsi1pk; void gsi1sk; void gsi2pk; void gsi2sk; void entity; void ttl; void _v;
  return rest as T;
}

const unwrapAll = <T>(items: StoredItem[]): T[] => items.map((i) => unwrap<T>(i)!).filter(Boolean);

export interface PlatformSettings {
  proctoringPolicy: ProctoringPolicy;
  registrationOpen: boolean;
  maintenanceNote?: string;
  updatedAt: string;
}

export interface StoredCredential {
  email: string;
  userId: string;
  passwordHash: string;
  salt: string;
  verificationCode?: string;
  resetCode?: string;
  verified: boolean;
  createdAt: string;
}

export class Repositories {
  constructor(public readonly store: DocumentStore) {}

  /* ------------------------------------------------------------- users */

  async getUser(userId: string): Promise<UserProfile | undefined> {
    return unwrap<UserProfile>(await this.store.get(K.user(userId).pk, K.user(userId).sk));
  }

  async findUserByEmail(email: string): Promise<UserProfile | undefined> {
    const res = await this.store.query({ pk: `EMAIL#${email.toLowerCase()}`, index: 'gsi1', limit: 1 });
    return unwrap<UserProfile>(res.items[0]);
  }

  async saveUser(profile: UserProfile): Promise<void> {
    await this.store.put({
      ...K.user(profile.userId), entity: 'user',
      ...K.userByEmail(profile.email),
      ...profile,
    });
  }

  async getCredential(email: string): Promise<StoredCredential | undefined> {
    const key = K.credential(email);
    return unwrap<StoredCredential>(await this.store.get(key.pk, key.sk));
  }

  async saveCredential(cred: StoredCredential): Promise<void> {
    await this.store.put({ ...K.credential(cred.email), entity: 'credential', ...cred });
  }

  async setWalletNonce(userId: string, nonce: string, ttlSec = 600): Promise<void> {
    await this.store.put({
      ...K.walletNonce(userId), entity: 'wallet_nonce', nonce,
      ttl: Math.floor(Date.now() / 1000) + ttlSec,
    });
  }

  async getWalletNonce(userId: string): Promise<string | undefined> {
    const key = K.walletNonce(userId);
    const item = await this.store.get<StoredItem & { nonce?: string }>(key.pk, key.sk);
    return item?.nonce;
  }

  async clearWalletNonce(userId: string): Promise<void> {
    const key = K.walletNonce(userId);
    await this.store.delete(key.pk, key.sk);
  }

  /** Returns the new count. Enforces the daily upload quota. */
  async bumpUploadQuota(userId: string, localDate: string): Promise<number> {
    const key = K.uploadQuota(userId, localDate);
    const updated = await this.store.update<StoredItem & { count: number }>(key.pk, key.sk, (current) => ({
      ...key, entity: 'upload_quota', localDate,
      count: (current?.count ?? 0) + 1,
      ttl: Math.floor(Date.now() / 1000) + 3 * 86_400,
    }));
    return updated?.count ?? 1;
  }

  /* ----------------------------------------------------------- courses */

  async getCourse(courseId: string): Promise<Course | undefined> {
    const key = K.course(courseId);
    return unwrap<Course>(await this.store.get(key.pk, key.sk));
  }

  async saveCourse(course: Course): Promise<void> {
    await this.store.put({
      ...K.course(course.courseId), entity: 'course',
      gsi1pk: K.coursesByOwner(course.ownerId), gsi1sk: `COURSE#${course.createdAt}`,
      ...(course.visibility === 'public'
        ? { gsi2pk: K.publicCourses(), gsi2sk: `COURSE#${course.createdAt}` }
        : {}),
      ...course,
    });
  }

  async listCoursesByOwner(ownerId: string, limit = 100): Promise<Course[]> {
    const res = await this.store.query({ pk: K.coursesByOwner(ownerId), index: 'gsi1', limit });
    return unwrapAll<Course>(res.items);
  }

  async listPublicCourses(limit = 100): Promise<Course[]> {
    const res = await this.store.query({ pk: K.publicCourses(), index: 'gsi2', limit });
    return unwrapAll<Course>(res.items);
  }

  async saveEnrollment(enrollment: Enrollment): Promise<void> {
    await this.store.put({
      ...K.enrollment(enrollment.courseId, enrollment.userId), entity: 'enrollment',
      gsi1pk: K.enrollmentsByUser(enrollment.userId), gsi1sk: `ENROLL#${enrollment.courseId}`,
      ...enrollment,
    });
  }

  async listEnrollmentsByUser(userId: string): Promise<Enrollment[]> {
    const res = await this.store.query({ pk: K.enrollmentsByUser(userId), index: 'gsi1', limit: 200 });
    return unwrapAll<Enrollment>(res.items);
  }

  async listEnrollmentsByCourse(courseId: string): Promise<Enrollment[]> {
    const res = await this.store.query({ pk: `COURSE#${courseId}`, skPrefix: SK.enrollPrefix, limit: 500 });
    return unwrapAll<Enrollment>(res.items);
  }

  async removeEnrollment(courseId: string, userId: string): Promise<void> {
    const key = K.enrollment(courseId, userId);
    await this.store.delete(key.pk, key.sk);
  }

  /* ---------------------------------------------------------- lectures */

  async saveLecture(lecture: Lecture): Promise<void> {
    await this.store.put({
      ...K.lecture(lecture.courseId, lecture.order, lecture.lectureId), entity: 'lecture',
      gsi1pk: K.lectureById(lecture.lectureId), gsi1sk: 'META',
      ...lecture,
    });
  }

  async getLecture(lectureId: string): Promise<Lecture | undefined> {
    const res = await this.store.query({ pk: K.lectureById(lectureId), index: 'gsi1', limit: 1 });
    return unwrap<Lecture>(res.items[0]);
  }

  async listLectures(courseId: string): Promise<Lecture[]> {
    const res = await this.store.query({ pk: `COURSE#${courseId}`, skPrefix: SK.lecturePrefix, limit: 500 });
    return unwrapAll<Lecture>(res.items);
  }

  async deleteLecture(lecture: Lecture): Promise<void> {
    const key = K.lecture(lecture.courseId, lecture.order, lecture.lectureId);
    await this.store.delete(key.pk, key.sk);
    // Everything hanging off the lecture partition goes with it.
    const res = await this.store.query({ pk: `LECTURE#${lecture.lectureId}`, limit: 2000 });
    await this.store.deleteMany(res.items.map((i) => ({ pk: i.pk, sk: i.sk })));
  }

  async saveAsset(asset: SourceAsset): Promise<void> {
    await this.store.put({ ...K.asset(asset.lectureId, asset.assetId), entity: 'asset', ...asset });
  }

  async listAssets(lectureId: string): Promise<SourceAsset[]> {
    const res = await this.store.query({ pk: `LECTURE#${lectureId}`, skPrefix: SK.assetPrefix, limit: 500 });
    return unwrapAll<SourceAsset>(res.items);
  }

  /* -------------------------------------------------------------- jobs */

  async saveJob(job: ProcessingJob): Promise<void> {
    await this.store.put({
      ...K.job(job.lectureId), entity: 'job',
      gsi1pk: K.jobsByStatus(job.overallStatus), gsi1sk: job.updatedAt,
      ...job,
    });
  }

  async getJob(lectureId: string): Promise<ProcessingJob | undefined> {
    const key = K.job(lectureId);
    return unwrap<ProcessingJob>(await this.store.get(key.pk, key.sk));
  }

  async listJobsByStatus(status: string, limit = 100): Promise<ProcessingJob[]> {
    const res = await this.store.query({ pk: K.jobsByStatus(status), index: 'gsi1', limit, reverse: true });
    return unwrapAll<ProcessingJob>(res.items);
  }

  async saveExtraction(extraction: ExtractionResult): Promise<void> {
    await this.store.put({ ...K.extraction(extraction.lectureId), entity: 'extraction', ...extraction });
  }

  async getExtraction(lectureId: string): Promise<ExtractionResult | undefined> {
    const key = K.extraction(lectureId);
    return unwrap<ExtractionResult>(await this.store.get(key.pk, key.sk));
  }

  /* ------------------------------------------- generated content */

  async saveOutline(outline: Outline): Promise<void> {
    await this.store.put({ ...K.outline(outline.lectureId, outline.version), entity: 'outline', ...outline });
  }

  async latestOutline(lectureId: string): Promise<Outline | undefined> {
    const res = await this.store.query({ pk: `LECTURE#${lectureId}`, skPrefix: SK.outlinePrefix, limit: 1, reverse: true });
    return unwrap<Outline>(res.items[0]);
  }

  async saveNotes(notes: Notes): Promise<void> {
    await this.store.put({ ...K.notes(notes.lectureId, notes.language, notes.version), entity: 'notes', ...notes });
  }

  async latestNotes(lectureId: string, language: string): Promise<Notes | undefined> {
    const res = await this.store.query({
      pk: `LECTURE#${lectureId}`, skPrefix: `${SK.notesPrefix}${language}#`, limit: 1, reverse: true,
    });
    return unwrap<Notes>(res.items[0]);
  }

  async saveQuiz(quiz: Quiz): Promise<void> {
    await this.store.put({
      ...K.quiz(quiz.lectureId, quiz.version), entity: 'quiz',
      // Indexed by id so an attempt can resolve its quiz without a scan.
      gsi1pk: K.quizById(quiz.quizId), gsi1sk: String(quiz.version).padStart(4, '0'),
      ...quiz,
    });
  }

  /** Latest version of a quiz, looked up by its id. */
  async findQuizById(quizId: string): Promise<Quiz | undefined> {
    const res = await this.store.query({ pk: K.quizById(quizId), index: 'gsi1', limit: 1, reverse: true });
    return unwrap<Quiz>(res.items[0]);
  }

  async latestQuiz(lectureId: string): Promise<Quiz | undefined> {
    const res = await this.store.query({ pk: `LECTURE#${lectureId}`, skPrefix: SK.quizPrefix, limit: 1, reverse: true });
    return unwrap<Quiz>(res.items[0]);
  }

  async getQuizByVersion(lectureId: string, version: number): Promise<Quiz | undefined> {
    const key = K.quiz(lectureId, version);
    return unwrap<Quiz>(await this.store.get(key.pk, key.sk));
  }

  async saveChunks(chunks: Chunk[]): Promise<void> {
    await this.store.putMany(chunks.map((c) => ({
      ...K.chunk(c.lectureId, c.chunkId), entity: 'chunk', ...c,
    })));
  }

  async listChunks(lectureId: string): Promise<Chunk[]> {
    const res = await this.store.query({ pk: `LECTURE#${lectureId}`, skPrefix: SK.chunkPrefix, limit: 2000 });
    return unwrapAll<Chunk>(res.items);
  }

  async deleteChunks(lectureId: string): Promise<number> {
    const res = await this.store.query({ pk: `LECTURE#${lectureId}`, skPrefix: SK.chunkPrefix, limit: 2000 });
    await this.store.deleteMany(res.items.map((i) => ({ pk: i.pk, sk: i.sk })));
    return res.items.length;
  }

  async allChunks(limit = 5000): Promise<Chunk[]> {
    return unwrapAll<Chunk>(await this.store.scanEntity('chunk', limit));
  }

  /** Operational listing of every profile. Used by the leaderboard job. */
  async allUsers(limit = 5000): Promise<UserProfile[]> {
    return unwrapAll<UserProfile>(await this.store.scanEntity('user', limit));
  }

  async countUsers(): Promise<number> {
    return (await this.store.scanEntity('user', 2)).length;
  }

  /* ---------------------------------------------------------- attempts */

  async saveAttempt(attempt: Attempt): Promise<void> {
    await this.store.put({
      ...K.attempt(attempt.userId, attempt.attemptId), entity: 'attempt',
      gsi1pk: K.attemptsByQuiz(attempt.quizId), gsi1sk: `${attempt.submittedAt ?? attempt.startedAt}#${attempt.attemptId}`,
      gsi2pk: K.attemptById(attempt.attemptId), gsi2sk: 'META',
      ...attempt,
    });
  }

  async getAttempt(userId: string, attemptId: string): Promise<Attempt | undefined> {
    const key = K.attempt(userId, attemptId);
    return unwrap<Attempt>(await this.store.get(key.pk, key.sk));
  }

  async findAttempt(attemptId: string): Promise<Attempt | undefined> {
    const res = await this.store.query({ pk: K.attemptById(attemptId), index: 'gsi2', limit: 1 });
    return unwrap<Attempt>(res.items[0]);
  }

  async listAttemptsByUser(userId: string, limit = 200): Promise<Attempt[]> {
    const res = await this.store.query({ pk: `USER#${userId}`, skPrefix: SK.attemptPrefix, limit });
    return unwrapAll<Attempt>(res.items);
  }

  async listAttemptsByQuiz(quizId: string, limit = 1000): Promise<Attempt[]> {
    const res = await this.store.query({ pk: K.attemptsByQuiz(quizId), index: 'gsi1', limit });
    return unwrapAll<Attempt>(res.items);
  }

  async saveQuestionAggregates(aggregates: QuestionAggregate[]): Promise<void> {
    await this.store.putMany(aggregates.map((a) => ({
      ...K.questionAggregate(a.quizId, a.questionId), entity: 'question_aggregate', ...a,
    })));
  }

  async listQuestionAggregates(quizId: string): Promise<QuestionAggregate[]> {
    const res = await this.store.query({ pk: `QUIZ#${quizId}`, skPrefix: SK.aggregatePrefix, limit: 500 });
    return unwrapAll<QuestionAggregate>(res.items);
  }

  /* ---------------------------------------------------------- progress */

  async getProgress(userId: string, lectureId: string): Promise<LectureProgress | undefined> {
    const key = K.progress(userId, lectureId);
    return unwrap<LectureProgress>(await this.store.get(key.pk, key.sk));
  }

  async updateProgress(
    userId: string, lectureId: string, mutate: (current: LectureProgress | undefined) => LectureProgress,
  ): Promise<LectureProgress> {
    const key = K.progress(userId, lectureId);
    const next = await this.store.update<StoredItem & LectureProgress>(key.pk, key.sk, (current) => ({
      ...key, entity: 'progress', ...mutate(current ? unwrap<LectureProgress>(current) : undefined),
    }));
    return unwrap<LectureProgress>(next)!;
  }

  async listProgress(userId: string, limit = 500): Promise<LectureProgress[]> {
    const res = await this.store.query({ pk: `USER#${userId}`, skPrefix: SK.progressPrefix, limit });
    return unwrapAll<LectureProgress>(res.items);
  }

  async saveAnnotation(a: Annotation): Promise<void> {
    await this.store.put({ ...K.annotation(a.userId, a.lectureId, a.annotationId), entity: 'annotation', ...a });
  }

  async listAnnotations(userId: string, lectureId: string): Promise<Annotation[]> {
    const res = await this.store.query({
      pk: `USER#${userId}`, skPrefix: `${SK.annotationPrefix}${lectureId}#`, limit: 500,
    });
    return unwrapAll<Annotation>(res.items);
  }

  async deleteAnnotation(userId: string, lectureId: string, annotationId: string): Promise<void> {
    const key = K.annotation(userId, lectureId, annotationId);
    await this.store.delete(key.pk, key.sk);
  }

  /* ------------------------------------------------------ gamification */

  /** Returns false when this exact award already exists. */
  async awardPoints(event: PointsEvent): Promise<boolean> {
    try {
      await this.store.put({
        ...K.pointsEvent(event.userId, event.idempotencyKey), entity: 'points_event',
        gsi1pk: K.pointsByScope(event.courseId), gsi1sk: `${event.at}#${event.userId}`,
        gsi2pk: K.pointsByScope(undefined), gsi2sk: `${event.at}#${event.userId}`,
        ...event,
      }, { ifNotExists: true });
      return true;
    } catch (error) {
      if (error instanceof ConditionFailedError) return false;
      throw error;
    }
  }

  async listPointsEvents(userId: string, limit = 500): Promise<PointsEvent[]> {
    const res = await this.store.query({ pk: `USER#${userId}`, skPrefix: SK.pointsPrefix, limit });
    return unwrapAll<PointsEvent>(res.items);
  }

  async listPointsForScope(courseId: string | undefined, limit = 5000): Promise<PointsEvent[]> {
    const res = await this.store.query({
      pk: K.pointsByScope(courseId), index: courseId ? 'gsi1' : 'gsi2', limit,
    });
    return unwrapAll<PointsEvent>(res.items);
  }

  async getStreak(userId: string): Promise<Streak | undefined> {
    const key = K.streak(userId);
    return unwrap<Streak>(await this.store.get(key.pk, key.sk));
  }

  async saveStreak(streak: Streak): Promise<void> {
    await this.store.put({ ...K.streak(streak.userId), entity: 'streak', ...streak });
  }

  async grantAchievement(a: Achievement): Promise<boolean> {
    try {
      await this.store.put({ ...K.achievement(a.userId, a.code), entity: 'achievement', ...a }, { ifNotExists: true });
      return true;
    } catch (error) {
      if (error instanceof ConditionFailedError) return false;
      throw error;
    }
  }

  async listAchievements(userId: string): Promise<Achievement[]> {
    const res = await this.store.query({ pk: `USER#${userId}`, skPrefix: SK.achievementPrefix, limit: 100 });
    return unwrapAll<Achievement>(res.items);
  }

  async saveLeaderboard(snapshot: LeaderboardSnapshot): Promise<void> {
    await this.store.put({
      ...K.leaderboard(snapshot.scope, snapshot.courseId, snapshot.period),
      entity: 'leaderboard', ...snapshot,
    });
  }

  async getLeaderboard(scope: string, courseId: string | undefined, period: string): Promise<LeaderboardSnapshot | undefined> {
    const key = K.leaderboard(scope, courseId, period);
    return unwrap<LeaderboardSnapshot>(await this.store.get(key.pk, key.sk));
  }

  /* ------------------------------------------------------------- goals */

  async saveGoal(goal: Goal): Promise<void> {
    await this.store.put({
      ...K.goal(goal.userId, goal.goalId), entity: 'goal',
      gsi1pk: K.goalById(goal.goalId), gsi1sk: 'META',
      gsi2pk: K.goalDeadlines(), gsi2sk: `${goal.terms.deadline}#${goal.goalId}`,
      ...goal,
    });
  }

  async getGoal(userId: string, goalId: string): Promise<Goal | undefined> {
    const key = K.goal(userId, goalId);
    return unwrap<Goal>(await this.store.get(key.pk, key.sk));
  }

  async findGoal(goalId: string): Promise<Goal | undefined> {
    const res = await this.store.query({ pk: K.goalById(goalId), index: 'gsi1', limit: 1 });
    return unwrap<Goal>(res.items[0]);
  }

  async listGoals(userId: string, limit = 100): Promise<Goal[]> {
    const res = await this.store.query({ pk: `USER#${userId}`, skPrefix: SK.goalPrefix, limit });
    return unwrapAll<Goal>(res.items);
  }

  async listGoalsByDeadline(from: string, to: string, limit = 500): Promise<Goal[]> {
    const res = await this.store.query({
      pk: K.goalDeadlines(), index: 'gsi2', skFrom: from, skTo: to, limit,
    });
    return unwrapAll<Goal>(res.items);
  }

  async saveChainTx(tx: ChainTransaction): Promise<void> {
    await this.store.put({ ...K.chainTx(tx.goalId, tx.txHash), entity: 'chain_tx', ...tx });
  }

  async listChainTx(goalId: string): Promise<ChainTransaction[]> {
    const res = await this.store.query({ pk: `GOAL#${goalId}`, skPrefix: 'TX#', limit: 100 });
    return unwrapAll<ChainTransaction>(res.items);
  }

  /** Replay protection for settlement. False means this request already ran. */
  async claimSettlement(goalId: string, idempotencyKey: string): Promise<boolean> {
    try {
      await this.store.put({
        ...K.settlementLock(goalId, idempotencyKey), entity: 'settlement_lock',
        claimedAt: new Date().toISOString(),
      }, { ifNotExists: true });
      return true;
    } catch (error) {
      if (error instanceof ConditionFailedError) return false;
      throw error;
    }
  }

  /* ------------------------------------------------------------- tutor */

  async saveConversation(c: TutorConversation): Promise<void> {
    await this.store.put({ ...K.conversation(c.userId, c.conversationId), entity: 'conversation', ...c });
  }

  async getConversation(userId: string, conversationId: string): Promise<TutorConversation | undefined> {
    const key = K.conversation(userId, conversationId);
    return unwrap<TutorConversation>(await this.store.get(key.pk, key.sk));
  }

  async listConversations(userId: string, limit = 50): Promise<TutorConversation[]> {
    const res = await this.store.query({ pk: `USER#${userId}`, skPrefix: SK.convPrefix, limit, reverse: true });
    return unwrapAll<TutorConversation>(res.items);
  }

  async saveMessage(m: TutorMessage & { userId: string; lectureId?: string; courseId: string }): Promise<void> {
    await this.store.put({
      ...K.message(m.conversationId, m.createdAt, m.messageId), entity: 'tutor_message',
      // Only student questions are indexed for confusion detection.
      ...(m.role === 'user' && m.lectureId
        ? { gsi1pk: K.lectureQuestions(m.lectureId), gsi1sk: `${m.createdAt}#${m.messageId}` }
        : {}),
      ...m,
    });
  }

  async listMessages(conversationId: string, limit = 100): Promise<TutorMessage[]> {
    const res = await this.store.query({ pk: `CONV#${conversationId}`, skPrefix: SK.messagePrefix, limit });
    return unwrapAll<TutorMessage>(res.items);
  }

  async listLectureQuestions(lectureId: string, limit = 1000): Promise<(TutorMessage & { userId: string; lectureId: string })[]> {
    const res = await this.store.query({ pk: K.lectureQuestions(lectureId), index: 'gsi1', limit });
    return unwrapAll<TutorMessage & { userId: string; lectureId: string }>(res.items);
  }

  /* --------------------------------------------------------- analytics */

  async saveEngagementEvents(events: EngagementEvent[]): Promise<void> {
    // Raw events expire; the heatmap computed from them does not. Keeping a
    // per-student playback history indefinitely would serve no one.
    const expiresAt = Math.floor(Date.now() / 1000) + analyticsConfig.eventRetentionDays * 86400;
    await this.store.putMany(events.map((e) => ({
      ...K.engagement(e.lectureId, e.at, e.eventId), entity: 'engagement_event', ttl: expiresAt, ...e,
    })));
  }

  async listEngagementEvents(lectureId: string, limit = 5000): Promise<EngagementEvent[]> {
    const res = await this.store.query({ pk: `LECTURE#${lectureId}`, skPrefix: SK.eventPrefix, limit });
    return unwrapAll<EngagementEvent>(res.items);
  }

  async saveHeatmap(h: LectureHeatmap): Promise<void> {
    await this.store.put({ ...K.heatmap(h.lectureId), entity: 'heatmap', ...h });
  }

  async getHeatmap(lectureId: string): Promise<LectureHeatmap | undefined> {
    const key = K.heatmap(lectureId);
    return unwrap<LectureHeatmap>(await this.store.get(key.pk, key.sk));
  }

  /* ------------------------------------------------------ peer teaching */

  async savePeer(p: PeerExplanation): Promise<void> {
    await this.store.put({
      ...K.peer(p.lectureId, p.explanationId), entity: 'peer_explanation',
      gsi1pk: K.peerByStatus(p.status), gsi1sk: `${p.createdAt}#${p.explanationId}`,
      gsi2pk: K.peerById(p.explanationId), gsi2sk: 'META',
      ...p,
    });
  }

  async listPeer(lectureId: string): Promise<PeerExplanation[]> {
    const res = await this.store.query({ pk: `LECTURE#${lectureId}`, skPrefix: SK.peerPrefix, limit: 200 });
    return unwrapAll<PeerExplanation>(res.items);
  }

  async findPeer(explanationId: string): Promise<PeerExplanation | undefined> {
    const res = await this.store.query({ pk: K.peerById(explanationId), index: 'gsi2', limit: 1 });
    return unwrap<PeerExplanation>(res.items[0]);
  }

  async listPeerByStatus(status: string, limit = 200): Promise<PeerExplanation[]> {
    const res = await this.store.query({ pk: K.peerByStatus(status), index: 'gsi1', limit });
    return unwrapAll<PeerExplanation>(res.items);
  }

  /** False when this user already voted on this explanation. */
  async recordPeerVote(explanationId: string, userId: string, kind: string): Promise<boolean> {
    try {
      await this.store.put({
        ...K.peerVote(explanationId, userId), entity: 'peer_vote', kind,
        at: new Date().toISOString(),
      }, { ifNotExists: true });
      return true;
    } catch (error) {
      if (error instanceof ConditionFailedError) return false;
      throw error;
    }
  }

  /* -------------------------------------------------- confusion & notes */

  async saveCluster(c: ConfusionCluster): Promise<void> {
    await this.store.put({ ...K.cluster(c.lectureId, c.clusterId), entity: 'confusion_cluster', ...c });
  }

  async listClusters(lectureId: string): Promise<ConfusionCluster[]> {
    const res = await this.store.query({ pk: `LECTURE#${lectureId}`, skPrefix: SK.clusterPrefix, limit: 100 });
    return unwrapAll<ConfusionCluster>(res.items);
  }

  async replaceClusters(lectureId: string, clusters: ConfusionCluster[]): Promise<void> {
    const existing = await this.store.query({ pk: `LECTURE#${lectureId}`, skPrefix: SK.clusterPrefix, limit: 200 });
    // Approved clusters survive recomputation; an instructor's decision stands.
    const keep = new Set(unwrapAll<ConfusionCluster>(existing.items).filter((c) => c.status !== 'new').map((c) => c.clusterId));
    await this.store.deleteMany(existing.items
      .filter((i) => !keep.has(String((i as unknown as ConfusionCluster).clusterId)))
      .map((i) => ({ pk: i.pk, sk: i.sk })));
    await this.store.putMany(clusters.map((c) => ({
      ...K.cluster(c.lectureId, c.clusterId), entity: 'confusion_cluster', ...c,
    })));
  }

  async saveClarification(c: Clarification): Promise<void> {
    await this.store.put({ ...K.clarification(c.lectureId, c.clarificationId), entity: 'clarification', ...c });
  }

  async listClarifications(lectureId: string): Promise<Clarification[]> {
    const res = await this.store.query({ pk: `LECTURE#${lectureId}`, skPrefix: SK.clarificationPrefix, limit: 100 });
    return unwrapAll<Clarification>(res.items);
  }

  /* -------------------------------------------------------- proctoring */

  async saveProctoring(session: ProctoringSession): Promise<void> {
    await this.store.put({
      ...K.proctoring(session.sessionId), entity: 'proctoring_session',
      gsi1pk: K.proctoringByCourse(session.courseId), gsi1sk: `${session.startedAt}#${session.sessionId}`,
      gsi2pk: K.proctoringRetention(), gsi2sk: session.deleteAfter,
      // The stored TTL is a backstop; the retention job deletes the recordings.
      ttl: Math.floor(new Date(session.deleteAfter).getTime() / 1000) + 86_400,
      ...session,
    });
  }

  async getProctoring(sessionId: string): Promise<ProctoringSession | undefined> {
    const key = K.proctoring(sessionId);
    return unwrap<ProctoringSession>(await this.store.get(key.pk, key.sk));
  }

  async listProctoringByCourse(courseId: string, limit = 200): Promise<ProctoringSession[]> {
    const res = await this.store.query({ pk: K.proctoringByCourse(courseId), index: 'gsi1', limit, reverse: true });
    return unwrapAll<ProctoringSession>(res.items);
  }

  async listProctoringDueForDeletion(before: string, limit = 200): Promise<ProctoringSession[]> {
    const res = await this.store.query({
      pk: K.proctoringRetention(), index: 'gsi2', skTo: before, limit,
    });
    return unwrapAll<ProctoringSession>(res.items);
  }

  /* -------------------------------------------------- translation/audio */

  async saveTranslation(t: TranslationRecord): Promise<void> {
    await this.store.put({
      ...K.translation(t.sourceKind, t.sourceId, t.sourceVersion, t.targetLanguage),
      entity: 'translation', ...t,
    });
  }

  async getTranslation(kind: string, sourceId: string, version: number, language: string): Promise<TranslationRecord | undefined> {
    const key = K.translation(kind, sourceId, version, language);
    return unwrap<TranslationRecord>(await this.store.get(key.pk, key.sk));
  }

  async saveAudio(a: AudioAsset): Promise<void> {
    await this.store.put({ ...K.audio(a.noteId, a.noteVersion, a.language, a.voice), entity: 'audio', ...a });
  }

  async getAudio(noteId: string, version: number, language: string, voice: string): Promise<AudioAsset | undefined> {
    const key = K.audio(noteId, version, language, voice);
    return unwrap<AudioAsset>(await this.store.get(key.pk, key.sk));
  }

  /* -------------------------------------- notifications, audit, settings */

  async saveNotification(n: Notification): Promise<void> {
    await this.store.put({ ...K.notification(n.userId, n.createdAt, n.notificationId), entity: 'notification', ...n });
  }

  async listNotifications(userId: string, limit = 50): Promise<Notification[]> {
    const res = await this.store.query({ pk: `USER#${userId}`, skPrefix: SK.notifPrefix, limit, reverse: true });
    return unwrapAll<Notification>(res.items);
  }

  async markNotificationsRead(userId: string, ids: string[]): Promise<void> {
    const all = await this.listNotifications(userId, 200);
    const target = new Set(ids);
    await this.store.putMany(all.filter((n) => target.has(n.notificationId)).map((n) => ({
      ...K.notification(n.userId, n.createdAt, n.notificationId), entity: 'notification', ...n, read: true,
    })));
  }

  async audit(event: AuditEvent): Promise<void> {
    const day = event.at.slice(0, 10);
    await this.store.put({ ...K.audit(day, event.at, event.auditId), entity: 'audit', ...event });
  }

  async listAudit(day: string, limit = 200): Promise<AuditEvent[]> {
    const res = await this.store.query({ pk: `AUDIT#${day}`, limit, reverse: true });
    return unwrapAll<AuditEvent>(res.items);
  }

  async getPlatformSettings(): Promise<PlatformSettings> {
    const key = K.platformSettings();
    const stored = unwrap<PlatformSettings>(await this.store.get(key.pk, key.sk));
    return stored ?? {
      proctoringPolicy: 'optional', registrationOpen: true, updatedAt: new Date().toISOString(),
    };
  }

  async savePlatformSettings(settings: PlatformSettings): Promise<void> {
    await this.store.put({ ...K.platformSettings(), entity: 'platform_settings', ...settings });
  }

  /* ------------------------------------------------------ review queue */

  async queueReview(userId: string, lectureId: string, topic: string, dueAt: string): Promise<void> {
    await this.store.put({
      ...K.reviewQueue(userId, lectureId, topic), entity: 'review_item',
      userId, lectureId, topic, dueAt, createdAt: new Date().toISOString(),
    });
  }

  async listReviewQueue(userId: string, limit = 100): Promise<{ lectureId: string; topic: string; dueAt: string }[]> {
    const res = await this.store.query({ pk: `USER#${userId}`, skPrefix: SK.reviewPrefix, limit });
    return unwrapAll<{ lectureId: string; topic: string; dueAt: string }>(res.items);
  }

  async clearReview(userId: string, lectureId: string, topic: string): Promise<void> {
    const key = K.reviewQueue(userId, lectureId, topic);
    await this.store.delete(key.pk, key.sk);
  }
}

export function createStore(): DocumentStore {
  if (config.store === 'postgres') {
    if (!config.postgres.url) {
      throw new Error(
        'EDFIRST_STORE=postgres needs a connection string in DATABASE_URL (or EDFIRST_POSTGRES_URL).',
      );
    }
    return new PostgresDocumentStore({
      connectionString: config.postgres.url,
      tableName: config.postgres.itemsTable,
      max: config.postgres.poolSize,
      // `pg` does not read `sslmode` from the URL the way psql does, so TLS is
      // decided here. Verification stays on unless explicitly disabled.
      ...(config.postgres.url.includes('sslmode=disable')
        ? {}
        : { ssl: { rejectUnauthorized: config.postgres.rejectUnauthorized } }),
    });
  }
  return new FileDocumentStore(path.join(config.dataDir, 'table.json'));
}

let singleton: Repositories | undefined;
export function repositories(): Repositories {
  singleton ??= new Repositories(createStore());
  return singleton;
}

export { ConditionFailedError, K, SK };
export type { DocumentStore, StoredItem };
export { FileDocumentStore, PostgresDocumentStore };
