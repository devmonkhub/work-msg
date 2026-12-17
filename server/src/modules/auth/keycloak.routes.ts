import type { FastifyInstance } from 'fastify';
import * as oidc from 'openid-client';
import type { Server as SocketServer } from 'socket.io';
import { z } from 'zod';
import type { AppConfig } from '../../config.js';
import type { UserRepository } from '../users/user.repository.js';
import { SESSION_COOKIE } from './auth.constants.js';
import { registerKeycloakLogout } from './keycloak-logout.js';
import { sessionLifetimeSeconds, type SessionRepository } from './session.repository.js';

const flowCookie = '__Secure-ems_oidc';
const callbackPath = '/api/v1/auth/callback';
const flowSchema = z.object({
  verifier: z.string(),
  state: z.string(),
  nonce: z.string(),
  expiresAt: z.number(),
  chat: z.uuid().optional(),
});
const identitySchema = z.object({
  iss: z.string(),
  sub: z.string().min(1),
  iat: z.number().int(),
  sid: z.string().min(1).optional(),
  preferred_username: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(200).optional(),
  groups: z.array(z.string()),
});

export async function registerKeycloakRoutes(
  app: FastifyInstance,
  config: AppConfig,
  users: UserRepository,
  sessions: SessionRepository,
  io: SocketServer
): Promise<void> {
  const keycloak = config.keycloak;
  if (!keycloak) return;

  const redirectUri = new URL(callbackPath, config.clientOrigin).href;
  let discovery: Promise<oidc.Configuration> | undefined;
  const discover = () => discovery ??= oidc.discovery(
    new URL(keycloak.issuer), keycloak.clientId, keycloak.clientSecret, undefined,
    { execute: [oidc.enableNonRepudiationChecks] }
  ).catch((error: unknown) => {
    discovery = undefined;
    throw error;
  });

  app.get('/api/v1/auth/login', { config: { public: true } }, async (request, reply) => {
    const config = await discover().catch(() => null);
    if (!config) return reply.code(503).send({ error: { code: 'LOGIN_UNAVAILABLE', message: 'Корпоративный вход недоступен' } });
    const query = z.object({ chat: z.string().optional() }).parse(request.query);
    const chat = z.uuid().safeParse(query.chat).data;
    const verifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const flow = { verifier, state, nonce, chat, expiresAt: Date.now() + 300_000 };
    void reply.header('Cache-Control', 'no-store').setCookie(flowCookie, JSON.stringify(flow), {
      signed: true, httpOnly: true, secure: true, sameSite: 'lax', path: callbackPath, maxAge: 300,
    });
    return reply.redirect(oidc.buildAuthorizationUrl(config, {
      redirect_uri: redirectUri,
      scope: 'openid profile',
      code_challenge_method: 'S256',
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      state,
      nonce,
    }).href);
  });

  app.get(callbackPath, { config: { public: true } }, async (request, reply) => {
    void reply.header('Cache-Control', 'no-store').clearCookie(flowCookie, { path: callbackPath, secure: true });
    try {
      const signed = request.cookies[flowCookie];
      const unpacked = signed && request.unsignCookie(signed);
      if (!unpacked || !unpacked.valid || !unpacked.value) throw new Error('Missing login flow');
      const flow = flowSchema.parse(JSON.parse(unpacked.value) as unknown);
      if (flow.expiresAt <= Date.now()) throw new Error('Expired login flow');
      const callback = new URL(redirectUri);
      callback.search = new URL(request.url, config.clientOrigin).search;
      const tokens = await oidc.authorizationCodeGrant(await discover(), callback, {
        pkceCodeVerifier: flow.verifier,
        expectedState: flow.state,
        expectedNonce: flow.nonce,
        idTokenExpected: true,
      });
      const identity = identitySchema.parse(tokens.claims());
      if (!identity.groups.includes(keycloak.allowedGroup)) throw new Error('Missing messenger group');
      const user = users.resolveExternalIdentity(identity.iss, identity.sub, identity.preferred_username,
        identity.name ?? identity.preferred_username);
      const session = sessions.create(user.id, {
        issuer: identity.iss, subject: identity.sub, issuedAt: identity.iat, ...(identity.sid ? { sid: identity.sid } : {}),
      });
      void reply.setCookie(SESSION_COOKIE, session, {
        path: '/', httpOnly: true, secure: true, sameSite: 'lax', signed: true, maxAge: sessionLifetimeSeconds,
      });
      return reply.redirect(flow.chat ? `/?chat=${flow.chat}` : '/');
    } catch {
      request.log.warn('Corporate sign-in did not complete');
      return reply.redirect('/?login=failed');
    }
  });
  await registerKeycloakLogout(app, keycloak.clientId, discover, sessions, io);
}
