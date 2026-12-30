// Loopback-only provider. Keys, credentials and authorization codes exist only during this run.
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import Fastify from 'fastify';
import { Configuration, allowInsecureRequests } from 'openid-client';

// Replaces one provider endpoint with an outage or an error reply.
export type Fault = { path: '/token' | '/keys'; drop?: true; hang?: true; status?: number; body?: string | object };
type EmailClaims = { email?: unknown; email_verified?: unknown };

export async function localIssuer() {
  const server = Fastify();
  const secret = randomUUID(), { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const codes = new Map<string, URLSearchParams>();
  let subject = 'member-at-provider';
  let emailClaims: EmailClaims = { email: 'ignored@example.invalid' };
  let defect = '', issuer: string, fault: Fault | undefined;
  server.addHook('preHandler', async (req, res) => {
    if (fault?.path !== req.url) return;
    if (fault.hang) return new Promise<never>(() => {});
    if (fault.drop) {
      res.hijack();
      req.raw.socket.destroy();
      return;
    }
    return res.code(fault.status ?? 200).send(fault.body);
  });
  server.get('/authorize', (req, res) => {
    const params = new URL(req.url, issuer).searchParams;
    const code = randomUUID();
    codes.set(code, params);
    const back = new URL(params.get('redirect_uri')!);
    back.searchParams.set('code', code);
    back.searchParams.set('state', params.get('state')!);
    return res.redirect(back.href);
  });
  server.get('/keys', () => ({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'local', alg: 'RS256' }] }));
  server.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' },
    (_, body, done) => done(null, new URLSearchParams(String(body))));
  server.post<{ Body: URLSearchParams }>('/token', (req, res) => {
    const body = req.body, code = body.get('code')!, params = codes.get(code);
    codes.delete(code);
    const challenge = createHash('sha256').update(body.get('code_verifier') ?? '').digest('base64url');
    if (!params || body.get('client_secret') !== secret || body.get('client_id') !== 'checkin' ||
        body.get('redirect_uri') !== params.get('redirect_uri') || challenge !== params.get('code_challenge')) {
      return res.code(400).send({ error: 'invalid_grant' });
    }
    const iat = Math.floor(Date.now() / 1000);
    const payload = { iss: issuer, aud: 'checkin', sub: subject, nonce: params.get('nonce'),
      iat, exp: iat + 300, ...emailClaims, ...(defect ? { [defect]: defect === 'exp' ? iat - 600 : defect === 'sub' ? '' : 'wrong' } : {}) };
    const segment = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const jwt = segment({ alg: 'RS256', kid: 'local' }) + '.' + segment(payload);
    const signature = sign('sha256', Buffer.from(jwt), privateKey);
    if (defect === 'signature') signature[0] ^= 1;
    return { access_token: 'unused', token_type: 'Bearer', id_token: jwt + '.' + signature.toString('base64url') };
  });
  issuer = await server.listen({ host: '127.0.0.1', port: 0 });
  // A new Configuration starts with an empty signing key cache.
  const configure = (tokenEndpoint = issuer + '/token') => {
    const config = new Configuration({ issuer, authorization_endpoint: issuer + '/authorize',
      token_endpoint: tokenEndpoint, jwks_uri: issuer + '/keys' }, 'checkin', secret);
    allowInsecureRequests(config); // The application never relaxes transport security.
    return config;
  };
  return { config: configure(), configure, issuer, secret, setDefect: (value: string) => { defect = value; },
    setEmailClaims: (value: EmailClaims) => { emailClaims = value; },
    setSubject: (value: string) => { subject = value; }, setFault: (value?: Fault) => { fault = value; }, close: () => server.close() };
}
