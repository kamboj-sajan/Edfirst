/**
 * Single-table key layout.
 *
 * Centralised so an access pattern and its keys can be read side by side, and
 * so no route invents a key shape of its own. `docs/DATA-MODEL.md` lists every
 * access pattern these support.
 */
export const K = {
  user: (userId: string) => ({ pk: `USER#${userId}`, sk: 'PROFILE' }),
  userByEmail: (email: string) => ({ gsi1pk: `EMAIL#${email.toLowerCase()}`, gsi1sk: 'USER' }),
  credential: (email: string) => ({ pk: `CRED#${email.toLowerCase()}`, sk: 'SECRET' }),
  walletNonce: (userId: string) => ({ pk: `USER#${userId}`, sk: 'WALLETNONCE' }),
  uploadQuota: (userId: string, localDate: string) => ({ pk: `USER#${userId}`, sk: `QUOTA#${localDate}` }),

  course: (courseId: string) => ({ pk: `COURSE#${courseId}`, sk: 'META' }),
  coursesByOwner: (ownerId: string) => `OWNER#${ownerId}`,
  publicCourses: () => 'VISIBILITY#public',

  enrollment: (courseId: string, userId: string) => ({ pk: `COURSE#${courseId}`, sk: `ENROLL#${userId}` }),
  enrollmentsByUser: (userId: string) => `USERENROLL#${userId}`,

  lecture: (courseId: string, order: number, lectureId: string) =>
    ({ pk: `COURSE#${courseId}`, sk: `LECTURE#${String(order).padStart(5, '0')}#${lectureId}` }),
  lectureById: (lectureId: string) => `LECTURE#${lectureId}`,

  job: (lectureId: string) => ({ pk: `LECTURE#${lectureId}`, sk: 'JOB' }),
  jobsByStatus: (status: string) => `JOBSTATUS#${status}`,

  outline: (lectureId: string, version: number) => ({ pk: `LECTURE#${lectureId}`, sk: `OUTLINE#${String(version).padStart(4, '0')}` }),
  notes: (lectureId: string, language: string, version: number) =>
    ({ pk: `LECTURE#${lectureId}`, sk: `NOTES#${language}#${String(version).padStart(4, '0')}` }),
  quizById: (quizId: string) => `QUIZID#${quizId}`,
  quiz: (lectureId: string, version: number) => ({ pk: `LECTURE#${lectureId}`, sk: `QUIZ#${String(version).padStart(4, '0')}` }),
  chunk: (lectureId: string, chunkId: string) => ({ pk: `LECTURE#${lectureId}`, sk: `CHUNK#${chunkId}` }),
  extraction: (lectureId: string) => ({ pk: `LECTURE#${lectureId}`, sk: 'EXTRACTION' }),
  asset: (lectureId: string, assetId: string) => ({ pk: `LECTURE#${lectureId}`, sk: `ASSET#${assetId}` }),

  attempt: (userId: string, attemptId: string) => ({ pk: `USER#${userId}`, sk: `ATTEMPT#${attemptId}` }),
  attemptsByQuiz: (quizId: string) => `QUIZATTEMPT#${quizId}`,
  attemptById: (attemptId: string) => `ATTEMPT#${attemptId}`,
  questionAggregate: (quizId: string, questionId: string) => ({ pk: `QUIZ#${quizId}`, sk: `QAGG#${questionId}` }),

  progress: (userId: string, lectureId: string) => ({ pk: `USER#${userId}`, sk: `PROGRESS#${lectureId}` }),
  annotation: (userId: string, lectureId: string, annotationId: string) =>
    ({ pk: `USER#${userId}`, sk: `ANNOT#${lectureId}#${annotationId}` }),

  pointsEvent: (userId: string, idempotencyKey: string) => ({ pk: `USER#${userId}`, sk: `PTS#${idempotencyKey}` }),
  pointsByScope: (courseId?: string) => `POINTS#${courseId ?? 'GLOBAL'}`,
  streak: (userId: string) => ({ pk: `USER#${userId}`, sk: 'STREAK' }),
  achievement: (userId: string, code: string) => ({ pk: `USER#${userId}`, sk: `ACH#${code}` }),
  leaderboard: (scope: string, courseId: string | undefined, period: string) =>
    ({ pk: `LEADERBOARD#${scope}#${courseId ?? 'GLOBAL'}`, sk: period }),

  goal: (userId: string, goalId: string) => ({ pk: `USER#${userId}`, sk: `GOAL#${goalId}` }),
  goalById: (goalId: string) => `GOAL#${goalId}`,
  goalDeadlines: () => 'GOALDEADLINE',
  chainTx: (goalId: string, txHash: string) => ({ pk: `GOAL#${goalId}`, sk: `TX#${txHash}` }),
  settlementLock: (goalId: string, idempotencyKey: string) => ({ pk: `GOAL#${goalId}`, sk: `SETTLE#${idempotencyKey}` }),

  conversation: (userId: string, conversationId: string) => ({ pk: `USER#${userId}`, sk: `CONV#${conversationId}` }),
  message: (conversationId: string, createdAt: string, messageId: string) =>
    ({ pk: `CONV#${conversationId}`, sk: `MSG#${createdAt}#${messageId}` }),
  lectureQuestions: (lectureId: string) => `LECTUREQ#${lectureId}`,

  engagement: (lectureId: string, at: string, eventId: string) =>
    ({ pk: `LECTURE#${lectureId}`, sk: `EVT#${at}#${eventId}` }),
  heatmap: (lectureId: string) => ({ pk: `LECTURE#${lectureId}`, sk: 'HEATMAP' }),

  peer: (lectureId: string, explanationId: string) => ({ pk: `LECTURE#${lectureId}`, sk: `PEER#${explanationId}` }),
  peerByStatus: (status: string) => `PEERSTATUS#${status}`,
  peerById: (explanationId: string) => `PEER#${explanationId}`,
  peerVote: (explanationId: string, userId: string) => ({ pk: `PEER#${explanationId}`, sk: `VOTE#${userId}` }),

  cluster: (lectureId: string, clusterId: string) => ({ pk: `LECTURE#${lectureId}`, sk: `CFZ#${clusterId}` }),
  clarification: (lectureId: string, clarificationId: string) => ({ pk: `LECTURE#${lectureId}`, sk: `CLAR#${clarificationId}` }),

  proctoring: (sessionId: string) => ({ pk: `PROCTOR#${sessionId}`, sk: 'META' }),
  proctoringByCourse: (courseId: string) => `COURSEPROCTOR#${courseId}`,
  proctoringRetention: () => 'PROCTORRETENTION',

  translation: (kind: string, sourceId: string, version: number, language: string) =>
    ({ pk: `TRANSLATION#${kind}#${sourceId}#${String(version).padStart(4, '0')}`, sk: `LANG#${language}` }),
  audio: (noteId: string, version: number, language: string, voice: string) =>
    ({ pk: `AUDIO#${noteId}#${String(version).padStart(4, '0')}`, sk: `${language}#${voice}` }),

  notification: (userId: string, createdAt: string, id: string) =>
    ({ pk: `USER#${userId}`, sk: `NOTIF#${createdAt}#${id}` }),
  audit: (day: string, at: string, auditId: string) => ({ pk: `AUDIT#${day}`, sk: `${at}#${auditId}` }),
  platformSettings: () => ({ pk: 'PLATFORM', sk: 'SETTINGS' }),
  reviewQueue: (userId: string, lectureId: string, topic: string) =>
    ({ pk: `USER#${userId}`, sk: `REVIEW#${lectureId}#${topic}` }),
} as const;

export const SK = {
  lecturePrefix: 'LECTURE#',
  enrollPrefix: 'ENROLL#',
  attemptPrefix: 'ATTEMPT#',
  progressPrefix: 'PROGRESS#',
  pointsPrefix: 'PTS#',
  goalPrefix: 'GOAL#',
  convPrefix: 'CONV#',
  messagePrefix: 'MSG#',
  chunkPrefix: 'CHUNK#',
  eventPrefix: 'EVT#',
  peerPrefix: 'PEER#',
  clusterPrefix: 'CFZ#',
  clarificationPrefix: 'CLAR#',
  notifPrefix: 'NOTIF#',
  annotationPrefix: 'ANNOT#',
  achievementPrefix: 'ACH#',
  outlinePrefix: 'OUTLINE#',
  notesPrefix: 'NOTES#',
  quizPrefix: 'QUIZ#',
  assetPrefix: 'ASSET#',
  aggregatePrefix: 'QAGG#',
  reviewPrefix: 'REVIEW#',
} as const;
