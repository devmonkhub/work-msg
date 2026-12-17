import Fastify from 'fastify';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { Configuration } from 'openid-client';
import { Server } from 'socket.io';
import { expect, it, vi } from 'vitest';
import { migrateDatabase } from '../src/database/migrate-database.js';
import { openDatabase } from '../src/database/open-database.js';
import { registerKeycloakLogout } from '../src/modules/auth/keycloak-logout.js';
import { SessionRepository } from '../src/modules/auth/session.repository.js';
import { UserRepository } from '../src/modules/users/user.repository.js';
import { registerErrorHandler } from '../src/shared/http/error-response.js';

it('revokes only matching corporate sessions on verified Keycloak logout', async () => {
  const issuer = 'https://keycloak.example.test/realms/staff';
  const database = openDatabase(':memory:');
  migrateDatabase(database);
  const users = new UserRepository(database);
  const sessions = new SessionRepository(database, users);
  const user = users.resolveExternalIdentity(issuer, 'subject', 'staff', 'Staff');
  const now = Math.floor(Date.now() / 1000);
  const identity = { issuer, subject: 'subject', sid: 'first', issuedAt: now - 1 };
  const first = sessions.create(user.id, identity);
  const other = sessions.create(user.id, { ...identity, sid: 'second' });
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(publicKey), kid: 'signing-key', alg: 'RS256' };
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(Response.json({ keys: [jwk] }))));
  const app = Fastify();
  const io = new Server(app.server);
  try {
    registerErrorHandler(app);
    await registerKeycloakLogout(app, 'messenger', () => Promise.resolve({
      serverMetadata: () => ({ issuer, jwks_uri: `${issuer}/certs` }),
    } as Configuration), sessions, io);
    const sign = (audience: string) => new SignJWT({
      sid: 'first', events: { 'http://schemas.openid.net/event/backchannel-logout': {} },
    }).setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).setIssuer(issuer)
      .setAudience(audience).setIssuedAt(now).setExpirationTime(now + 60).setJti('logout-1').sign(privateKey);
    const send = async (audience: string) => app.inject({
      method: 'POST', url: '/api/v1/auth/backchannel-logout',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ logout_token: await sign(audience) }).toString(),
    });

    expect((await send('other-app')).statusCode).toBe(400);
    expect(sessions.fromToken(first).userId).toBe(user.id);
    expect((await send('messenger')).statusCode).toBe(200);
    expect(() => sessions.fromToken(first)).toThrow();
    expect(() => sessions.create(user.id, identity)).toThrow();
    const newer = sessions.create(user.id, { ...identity, issuedAt: now + 1 });
    expect((await send('messenger')).statusCode).toBe(200);
    expect(sessions.fromToken(other).userId).toBe(user.id);
    expect(sessions.fromToken(newer).userId).toBe(user.id);
  } finally {
    await app.close();
    await io.close();
    vi.unstubAllGlobals();
    database.close();
  }
});
