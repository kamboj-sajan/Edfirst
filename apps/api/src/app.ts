/**
 * Express application assembly.
 *
 * The same app object serves the local HTTP server and the Lambda handler, so
 * there is one routing table and one middleware chain regardless of where it
 * runs.
 */
import express from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import { config, publicConfig } from './config.js';
import { createAuthProvider } from './auth/index.js';
import {
  attachPrincipal, errorHandler, notFound, requestId,
} from './middleware.js';
import { repositories } from './repos/index.js';
import { authRoutes } from './routes/auth.js';
import { courseRoutes } from './routes/courses.js';
import { uploadRoutes } from './routes/uploads.js';
import { lectureRoutes } from './routes/lectures.js';
import { quizRoutes } from './routes/quiz.js';
import { tutorRoutes } from './routes/tutor.js';
import { progressRoutes } from './routes/progress.js';
import { goalRoutes } from './routes/goals.js';
import { gamificationRoutes } from './routes/gamification.js';
import { peerRoutes } from './routes/peer.js';
import { analyticsRoutes } from './routes/analytics.js';
import { proctoringRoutes } from './routes/proctoring.js';
import { contentRoutes } from './routes/content.js';
import { adminRoutes, notificationRoutes } from './routes/misc.js';
import { objectRoutes } from './routes/objects.js';

export function createApp(): express.Express {
  const app = express();
  const auth = createAuthProvider(repositories());

  app.set('trust proxy', true);
  app.disable('x-powered-by');

  app.use(requestId);
  app.use(cors({
    origin: config.corsOrigins.length === 1 && config.corsOrigins[0] === '*' ? true : config.corsOrigins,
    credentials: true,
  }));
  app.use(cookieParser());

  // Object PUTs stream raw bytes and must not be parsed as JSON.
  app.use((req, res, next) => {
    if (req.path === '/v1/objects' && req.method === 'PUT') return next();
    return express.json({ limit: '2mb' })(req, res, next);
  });

  app.use(attachPrincipal(auth));

  const v1 = express.Router();
  v1.use('/auth', authRoutes(auth));
  v1.use('/courses', courseRoutes());
  v1.use('/uploads', uploadRoutes());
  v1.use('/lectures', lectureRoutes());
  v1.use('/quiz', quizRoutes());
  v1.use('/tutor', tutorRoutes());
  v1.use('/progress', progressRoutes());
  v1.use('/goals', goalRoutes());
  v1.use('/gamification', gamificationRoutes());
  v1.use('/peer', peerRoutes());
  v1.use('/analytics', analyticsRoutes());
  v1.use('/proctoring', proctoringRoutes());
  v1.use('/content', contentRoutes());
  v1.use('/notifications', notificationRoutes());
  v1.use('/admin', adminRoutes());
  // Demo-mode object serving. Unused when S3 serves the browser directly.
  v1.use('/', objectRoutes());

  app.use('/v1', v1);

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', mode: config.mode, time: new Date().toISOString() });
  });
  app.get('/config', (_req, res) => res.json(publicConfig()));

  app.use((req, _res, next) => next(notFound(`No route matches ${req.method} ${req.path}.`)));
  app.use(errorHandler);

  return app;
}
