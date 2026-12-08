import type { FastifyInstance } from 'fastify';
import type { Server as SocketServer } from 'socket.io';
import { z } from 'zod';

import type { AppConfig } from '../../config.js';
import { uuidSchema } from '../../shared/validation/common-schemas.js';
import type { UserRepository } from '../users/user.repository.js';
import type { UserService } from '../users/user.service.js';
import { SESSION_COOKIE } from './auth.constants.js';
import { sessionLifetimeSeconds, type SessionRepository } from './session.repository.js';

const createDevSessionSchema = z.object({ userId: uuidSchema });

export function registerAuthRoutes(
  app: FastifyInstance,
  config: AppConfig,
  userRepository: UserRepository,
  userService: UserService,
  sessions: SessionRepository,
  io: SocketServer
): void {
  app.get('/api/v1/auth/mode', { config: { public: true } }, () => ({
    mode: config.keycloak ? 'keycloak' : config.devAuthEnabled ? 'demo' : 'disabled',
  }));

  if (config.devAuthEnabled && config.nodeEnv !== 'production') {
    app.post('/api/v1/dev/session', { config: { public: true } }, (request, reply) => {
      const { userId } = createDevSessionSchema.parse(request.body);
      const user = userRepository.requireActive(userId);
      void reply.setCookie(SESSION_COOKIE, sessions.create(userId), {
        path: '/',
        httpOnly: true,
        sameSite: 'strict',
        secure: false,
        signed: true,
        maxAge: sessionLifetimeSeconds,
      });
      return { user };
    });

    app.get('/api/v1/dev/users', { config: { public: true } }, () => ({ users: userService.list() }));
  }

  app.delete('/api/v1/session', (request, reply) => {
    sessions.revoke(request.currentSessionId);
    const room = io.in(`session:${request.currentSessionId}`);
    room.emit('session:ended');
    room.disconnectSockets(true);
    void reply.clearCookie(SESSION_COOKIE, { path: '/', secure: Boolean(config.keycloak) });
    return reply.status(204).send();
  });
}

