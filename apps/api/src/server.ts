/**
 * Local HTTP server.
 *
 * Also runs the scheduled work in-process, so a local run behaves like the
 * deployed system without needing EventBridge.
 */
import { createApp } from './app.js';
import { config } from './config.js';
import { logger } from './logger.js';
import { startScheduledJobs } from './jobs.js';

const app = createApp();

const server = app.listen(config.port, config.host, () => {
  logger.info('EdFirst API listening', {
    port: config.port,
    mode: config.mode,
    store: config.store,
    auth: config.auth.provider,
    inlineProcessing: config.inlineProcessing,
  });
  if (config.mode === 'demo') {
    logger.info('Demo mode: no cloud credentials are in use. AI answers and blockchain transactions are simulated and labelled as such.');
  }
});

if (config.inlineProcessing) startScheduledJobs();

const shutdown = (signal: string) => {
  logger.info('shutting down', { signal });
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
