import type { FastifyInstance } from 'fastify';

import type { AppConfig } from '../../config.js';
import { errors } from '../../shared/errors/errors.js';
import type { SessionRepository } from './session.repository.js';
import { sessionFromHttpRequest } from './session-reader.js';

export function registerAuthHooks(app: FastifyInstance, config: AppConfig, sessions: SessionRepository): void {
  app.decorateRequest('currentUserId', '');
  app.decorateRequest('currentSessionId', '');

  app.addHook('onRequest', (request, _reply, done) => {
    const { origin } = request.headers;
    if (origin && origin !== config.clientOrigin) {
      done(errors.forbidden('Недопустимый Origin'));
      return;
    }
    if (request.routeOptions.config.public === true) {
      done();
      return;
    }
    const session = sessionFromHttpRequest(request, sessions);
    request.currentUserId = session.userId;
    request.currentSessionId = session.id;
    done();
  });
}

