import type { IncomingMessage } from 'node:http';

import type { FastifyInstance, FastifyRequest } from 'fastify';

import { errors } from '../../shared/errors/errors.js';
import type { Session, SessionRepository } from './session.repository.js';
import { SESSION_COOKIE } from './auth.constants.js';

function requireSignedToken(
  signedCookie: string | undefined,
  unsignCookie: (value: string) => { valid: boolean; value: string | null }
): string {
  if (!signedCookie) throw errors.unauthenticated();
  const { valid, value } = unsignCookie(signedCookie);
  if (!valid || !value) throw errors.unauthenticated();
  return value;
}

export function sessionFromHttpRequest(request: FastifyRequest, sessions: SessionRepository): Session {
  return sessions.fromToken(requireSignedToken(request.cookies[SESSION_COOKIE], (value) => request.unsignCookie(value)));
}

export function sessionFromSocketRequest(
  app: FastifyInstance,
  request: IncomingMessage,
  sessions: SessionRepository
): Session {
  const cookies = app.parseCookie(request.headers.cookie ?? '');
  return sessions.fromToken(requireSignedToken(cookies[SESSION_COOKIE], (value) => app.unsignCookie(value)));
}

