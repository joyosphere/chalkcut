import { resolve } from 'node:path';

// Messages name only the setting (`Missing X` / `Invalid X`), never its value, so they are safe to log.
export class ConfigError extends Error {
  override name = 'ConfigError';
}

export function readConfig(env: NodeJS.ProcessEnv) {
  function required(key: string) {
    const value = env[key]?.trim();
    if (!value) throw new ConfigError(`Missing ${key}`);
    return value;
  }
  function integer(key: string, fallback: number, max: number) {
    const value = env[key] ?? String(fallback);
    if (!/^[1-9]\d*$/.test(value) || Number(value) > max) throw new ConfigError(`Invalid ${key}`);
    return Number(value);
  }
  // URL parse errors carry the input, which for DATABASE_URL includes the password.
  function url(key: string, value: string) {
    try { return new URL(value); } catch { throw new ConfigError(`Invalid ${key}`); }
  }
  const origin = url('PUBLIC_ORIGIN', required('PUBLIC_ORIGIN'));
  // Dev sign-in trusts whoever asks, so it runs only on a loopback origin, where plain HTTP is accepted too.
  const dev = env.AUTH_MODE === 'dev';
  if (dev && !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)) throw new ConfigError('Invalid PUBLIC_ORIGIN');
  if (!(origin.protocol === 'https:' || (dev && origin.protocol === 'http:')) || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new ConfigError('Invalid PUBLIC_ORIGIN');
  }
  const databaseUrl = required('DATABASE_URL');
  const database = url('DATABASE_URL', databaseUrl);
  if (!['postgres:', 'postgresql:'].includes(database.protocol) || database.search) throw new ConfigError('Invalid DATABASE_URL');
  // Connection-string query parameters could otherwise override verified TLS settings.
  if (env.DB_TLS && !['verify', 'disable'].includes(env.DB_TLS)) throw new ConfigError('Invalid DB_TLS');
  const authMode = env.AUTH_MODE;
  if (authMode !== 'google' && authMode !== 'disabled' && authMode !== 'dev') throw new ConfigError('Invalid AUTH_MODE');
  function deviceDigest(key: string) {
    const value = env[key];
    if (value !== undefined && !/^[0-9a-f]{64}$/.test(value)) throw new ConfigError(`Invalid ${key}`);
    return value;
  }
  const printerTokenSha256 = deviceDigest('STICKER_PRINTER_TOKEN_SHA256');
  const engineReaderTokenSha256 = deviceDigest('ENGINE_READER_TOKEN_SHA256');
  if (engineReaderTokenSha256 !== undefined && engineReaderTokenSha256 === printerTokenSha256) {
    throw new ConfigError('Invalid ENGINE_READER_TOKEN_SHA256');
  }
  let codes: unknown;
  try { codes = JSON.parse(required('STICKER_CODES')); } catch { throw new ConfigError('Invalid STICKER_CODES'); }
  if (!Array.isArray(codes) || codes.some(code => typeof code !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(code)) || new Set(codes).size !== codes.length) {
    throw new ConfigError('Invalid STICKER_CODES');
  }
  return {
    authMode, printerTokenSha256, engineReaderTokenSha256, sha: env.RELEASE_SHA || 'local',
    origin, databaseUrl, ssl: env.DB_TLS === 'disable' ? false as const : { rejectUnauthorized: true },
    clientId: authMode === 'google' ? required('GOOGLE_CLIENT_ID') : '',
    clientSecret: authMode === 'google' ? required('GOOGLE_CLIENT_SECRET') : '',
    codes: new Set<string>(codes), port: integer('PORT', 8080, 65535),
    sessionSeconds: integer('SESSION_SECONDS', 604800, 604800),
    assets: resolve(env.STATIC_ROOT || 'apps/web/dist'),
  };
}
