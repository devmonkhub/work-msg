import { initialSchemaMigration } from './001-initial-schema.js';
import { messageInteractionsMigration } from './002-message-interactions.js';
import { pinsAndForwardsMigration } from './003-pins-and-forwards.js';
import { pinNotificationLinksMigration } from './004-pin-notification-links.js';
import { redactPinNotificationsMigration } from './005-redact-pin-notifications.js';
import { messageLifecycleMigration } from './006-message-lifecycle.js';
import { attachmentsMigration } from './007-attachments.js';
import { sessionsMigration } from './008-sessions.js';
import { attachmentBatchesMigration } from './009-attachment-batches.js';
import { corporateSessionsMigration } from './010-corporate-sessions.js';
import type { Migration } from './migration.types.js';

export const migrations: readonly Migration[] = [
  initialSchemaMigration,
  messageInteractionsMigration,
  pinsAndForwardsMigration,
  pinNotificationLinksMigration,
  redactPinNotificationsMigration,
  messageLifecycleMigration,
  attachmentsMigration,
  sessionsMigration,
  attachmentBatchesMigration,
  corporateSessionsMigration,
];
