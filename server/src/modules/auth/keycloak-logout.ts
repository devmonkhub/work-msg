import type { FastifyInstance } from 'fastify';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { Configuration } from 'openid-client';
import type { Server as SocketServer } from 'socket.io';
import { z } from 'zod';
import { errors } from '../../shared/errors/errors.js';
import type { SessionRepository } from './session.repository.js';

const logoutEvent = 'http://schemas.openid.net/event/backchannel-logout';
const logoutClaims = z.object({
  iss: z.string().min(1),
  jti: z.string().min(1).max(255),
  iat: z.number().int(),
  exp: z.number().int(),
  sid: z.string().min(1).optional(),
  sub: z.string().min(1).optional(),
  nonce: z.undefined().optional(),
  events: z.object({ [logoutEvent]: z.record(z.string(), z.unknown()) }),
}).refine(({ sub, sid }) => Boolean(sub || sid));

export async function registerKeycloakLogout(
  app: FastifyInstance,
  clientId: string,
  discover: () => Promise<Configuration>,
  sessions: SessionRepository,
  io: SocketServer
): Promise<void> {
  let keys: ReturnType<typeof createRemoteJWKSet> | undefined;
  await app.register((routes, _options, done) => {
    routes.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' },
      (_request, body, next) => next(null, body));
    routes.post('/api/v1/auth/backchannel-logout', { bodyLimit: 16_384, config: { public: true } }, async (request, reply) => {
      if (typeof request.body !== 'string') throw errors.validation('Требуется форма от провайдера входа');
      const tokens = new URLSearchParams(request.body).getAll('logout_token');
      if (tokens.length !== 1 || !tokens[0]) throw errors.validation('Требуется один токен выхода');

      const metadata = (await discover()).serverMetadata();
      if (!metadata.jwks_uri || new URL(metadata.jwks_uri).protocol !== 'https:') {
        throw new Error('Keycloak discovery requires an HTTPS JWKS endpoint');
      }
      keys ??= createRemoteJWKSet(new URL(metadata.jwks_uri));
      const verified = await jwtVerify(tokens[0], keys, {
        issuer: metadata.issuer,
        audience: clientId,
        algorithms: ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512', 'EdDSA'],
        maxTokenAge: '5 minutes',
        clockTolerance: 5,
      }).catch(() => { throw errors.validation('Недействительный токен выхода'); });
      const claims = logoutClaims.parse(verified.payload);
      const revoked = sessions.revokeCorporate({
        issuer: claims.iss,
        subject: claims.sub ?? null,
        sid: claims.sid ?? null,
        issuedAt: claims.iat,
        eventId: claims.jti,
        expiresAt: claims.exp + 5,
      });
      for (const id of revoked) {
        const room = io.in(`session:${id}`);
        room.emit('session:ended');
        room.disconnectSockets(true);
      }
      return reply.code(200).send();
    });
    done();
  });
}
