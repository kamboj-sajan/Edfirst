/**
 * Notifications.
 *
 * In-app notifications are always stored. Push and email go through the
 * configured provider and are reported honestly: if delivery is not configured,
 * the record says so rather than claiming a send.
 */
import type { Notification } from '@edfirst/core';
import { newId } from '@edfirst/core';
import { logger } from '../logger.js';
import { repositories } from '../repos/index.js';
import { providers } from './providers.js';

export interface NotifyInput {
  kind: Notification['kind'];
  title: string;
  body: string;
  href?: string;
  /** Also attempt an out-of-app channel. */
  alsoPush?: boolean;
}

export async function notify(userId: string, input: NotifyInput): Promise<Notification> {
  const notification: Notification = {
    notificationId: newId('ntf'),
    userId,
    kind: input.kind,
    title: input.title,
    body: input.body,
    href: input.href,
    read: false,
    createdAt: new Date().toISOString(),
  };

  await repositories().saveNotification(notification);

  if (input.alsoPush) {
    try {
      const result = await providers().notifications.send({
        userId, title: input.title, body: input.body, href: input.href, channel: 'push',
      });
      if (!result.delivered) {
        logger.debug('push delivery not configured', { userId, kind: input.kind });
      }
    } catch (error) {
      // A failed push must never fail the action that triggered it.
      logger.warn('push delivery failed', { userId, reason: (error as Error).message });
    }
  }

  return notification;
}
