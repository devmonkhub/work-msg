import { isAbsolute, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';

import { z } from 'zod';

if (existsSync('.env')) loadEnvFile('.env');

const developmentSecret = 'local-development-secret-change-me-now';
const exampleSecret = 'replace-with-at-least-32-random-characters';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().positive().default(4100),
  CLIENT_ORIGIN: z.string().url().default('http://localhost:3000'),
  DATABASE_PATH: z.string().min(1).default('./data/ems-messenger.sqlite'),
  ATTACHMENT_DIRECTORY: z.string().min(1).default('./data/attachments'),
  DEV_AUTH_ENABLED: z.enum(['true', 'false']).default('true'),
  SESSION_SECRET: z.string().min(32).default(developmentSecret),
  KEYCLOAK_ISSUER: z.url({ protocol: /^https$/ }).optional(),
  KEYCLOAK_CLIENT_ID: z.string().min(1).optional(),
  KEYCLOAK_CLIENT_SECRET: z.string().min(1).optional(),
  KEYCLOAK_ALLOWED_GROUP: z.string().min(1).optional(),
  MESSAGE_MAX_LENGTH: z.coerce.number().int().min(1).max(50_000).default(8000),
});

type ConfigInput = Partial<Record<keyof z.infer<typeof schema>, string>>;

export function loadConfig(overrides: ConfigInput = {}) {
  const env = schema.parse({ ...process.env, ...overrides });
  const { KEYCLOAK_ISSUER: issuer, KEYCLOAK_CLIENT_ID: clientId,
    KEYCLOAK_CLIENT_SECRET: clientSecret, KEYCLOAK_ALLOWED_GROUP: allowedGroup } = env;
  const keycloak = issuer && clientId && clientSecret && allowedGroup
    ? { issuer, clientId, clientSecret, allowedGroup }
    : null;
  const clientOrigin = new URL(env.CLIENT_ORIGIN).origin;
  if ([issuer, clientId, clientSecret, allowedGroup].some(Boolean) && !keycloak) {
    throw new Error('Keycloak configuration is incomplete');
  }
  if (keycloak && !clientOrigin.startsWith('https://')) {
    throw new Error('Keycloak requires an HTTPS client origin');
  }
  if (env.NODE_ENV === 'production' &&
    (!keycloak || [developmentSecret, exampleSecret].includes(env.SESSION_SECRET)
      || env.DATABASE_PATH === ':memory:')) {
    throw new Error('Production requires Keycloak, an HTTPS client origin, a dedicated session secret and a persistent database');
  }
  if (env.NODE_ENV === 'production' &&
    (!isAbsolute(env.DATABASE_PATH) || !isAbsolute(env.ATTACHMENT_DIRECTORY))) {
    throw new Error('Production requires absolute DATABASE_PATH and ATTACHMENT_DIRECTORY paths');
  }
  return {
    nodeEnv: env.NODE_ENV,
    host: env.HOST,
    port: env.PORT,
    clientOrigin,
    databasePath: env.DATABASE_PATH === ':memory:' ? ':memory:' : resolve(env.DATABASE_PATH),
    attachmentDirectory: resolve(env.ATTACHMENT_DIRECTORY),
    devAuthEnabled: env.NODE_ENV !== 'production' && env.DEV_AUTH_ENABLED === 'true' && !keycloak,
    keycloak,
    sessionSecret: env.SESSION_SECRET,
    messageMaxLength: env.MESSAGE_MAX_LENGTH,
  };
}

export type AppConfig = ReturnType<typeof loadConfig>;
