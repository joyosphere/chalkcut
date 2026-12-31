import {
  Catch, Controller, Get, Inject, Injectable, Module, Req, Res, UseFilters, type ArgumentsHost, type ExceptionFilter,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  AuthorizationResponseError, ClientError, ResponseBodyError, WWWAuthenticateChallengeError, authorizationCodeGrant,
  buildAuthorizationUrl, calculatePKCECodeChallenge, enableNonRepudiationChecks, randomNonce,
  randomPKCECodeVerifier, randomState, type Configuration, type IDToken,
} from 'openid-client';

import type { loginAttempts } from './login-attempts.js';
import { destinations, loginDestination } from './login-destination.js';
import { SignInAvailability, type VerifiedIdentity } from './types.js';

// Fixed words only, so a diagnostic cannot carry a code, token, secret, claim or provider text.
export type LoginDiagnostic =
  | { outcome: 'invalid'; reason: 'destination' | 'transaction' | 'grant_rejected' | 'validation' | 'token_time' }
  | { outcome: 'unavailable'; reason: 'capacity' | 'provider_unreachable' | 'provider_response' | 'provider_error' }
  | { outcome: 'error'; reason: 'configuration' | 'identity_delivery' | 'unexpected' };

export type GoogleLoginSettings = {
  report: (diagnostic: LoginDiagnostic) => void;
  config: Configuration;
  origin: URL;
};

type Options = GoogleLoginSettings & {
  attempts: ReturnType<typeof loginAttempts>;
  verified: (identity: VerifiedIdentity, verifiedEmail: string | null) => Promise<string | string[]>;
};

// Accept a complete dot-atom address with DNS labels. Never repair or shorten a provider value.
function verifiedEmail({ email, email_verified }: IDToken): string | null {
  if (email_verified !== true || typeof email !== 'string' || email.length > 254) return null;
  const [local, domain, extra] = email.split('@');
  if (!domain || extra !== undefined || local.length > 64) return null;
  if (!local.split('.').every(part => /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+$/i.test(part))) return null;
  const labels = domain.split('.');
  if (labels.length < 2 || !labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) return null;
  return email;
}

const optionsToken = Symbol('google login');
const route = '/api/gyms/theclimb-seongsu/auth/google';
const cookieName = '__Host-checkin-login';
const lifetimeSeconds = 300;
const cookieAttrs = 'Path=/; Secure; HttpOnly; SameSite=Lax';

type LoginDestination = NonNullable<ReturnType<typeof loginDestination>>;
type LoginResult =
  | { destination: LoginDestination; sessionCookie?: string | string[] }
  | { failure: LoginDiagnostic; destination?: LoginDestination };

const failureStatus = {
  invalid: 400,
  unavailable: 503,
  error: 500,
} satisfies Record<LoginDiagnostic['outcome'], number>;

// Node's fetch reports network and local failures alike as a TypeError; only these cause codes prove the former.
const networkFaults = new Set<unknown>([
  'ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'EPIPE', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN',
  'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
]);

function isNetworkFailure(error: unknown) {
  if (error instanceof ClientError) return error.code === 'OAUTH_TIMEOUT';
  if (!(error instanceof TypeError)) return false;
  const { cause } = error;
  return typeof cause === 'object' && cause !== null && 'code' in cause && networkFaults.has(cause.code);
}

const providerFaults = new Set(['server_error', 'temporarily_unavailable']);
const configurationFaults = new Set([
  'invalid_client', 'invalid_request', 'invalid_scope', 'unauthorized_client', 'unsupported_grant_type', 'unsupported_response_type',
]);

function classify(error: unknown, params: URLSearchParams): 'cancelled' | LoginDiagnostic {
  if (error instanceof AuthorizationResponseError) {
    if (error.error === 'access_denied' && !params.has('code')) return 'cancelled';
    if (providerFaults.has(error.error)) return { outcome: 'unavailable', reason: 'provider_error' };
    if (configurationFaults.has(error.error)) return { outcome: 'error', reason: 'configuration' };
    return { outcome: 'invalid', reason: 'validation' };
  }
  if (error instanceof ResponseBodyError) {
    if (error.status === 429 || providerFaults.has(error.error)) return { outcome: 'unavailable', reason: 'provider_error' };
    if (error.error === 'invalid_grant') return { outcome: 'invalid', reason: 'grant_rejected' };
    if (configurationFaults.has(error.error)) return { outcome: 'error', reason: 'configuration' };
  }
  if (error instanceof WWWAuthenticateChallengeError) return { outcome: 'error', reason: 'configuration' };
  if (isNetworkFailure(error)) return { outcome: 'unavailable', reason: 'provider_unreachable' };
  if (error instanceof ClientError) {
    switch (error.code) {
      case 'OAUTH_JWT_TIMESTAMP_CHECK_FAILED':
        return { outcome: 'invalid', reason: 'token_time' };
      case 'OAUTH_JWT_CLAIM_COMPARISON_FAILED':
        return { outcome: 'invalid', reason: 'validation' };
      case 'OAUTH_INVALID_RESPONSE': {
        // The library attaches the body when the token reply itself is malformed.
        const detail = error.cause instanceof Error ? error.cause.cause : undefined;
        return typeof detail === 'object' && detail !== null && 'body' in detail
          ? { outcome: 'unavailable', reason: 'provider_response' }
          : { outcome: 'invalid', reason: 'validation' };
      }
      case 'OAUTH_PARSE_ERROR':
      case 'OAUTH_RESPONSE_IS_NOT_JSON':
      case 'OAUTH_RESPONSE_IS_NOT_CONFORM':
      case 'OAUTH_KEY_SELECTION_FAILED':
        return { outcome: 'unavailable', reason: 'provider_response' };
    }
  }
  return { outcome: 'error', reason: 'unexpected' };
}

function fail(res: FastifyReply, report: Options['report'], diagnostic: LoginDiagnostic) {
  report(diagnostic);
  return res.code(failureStatus[diagnostic.outcome]).header('Cache-Control', 'no-store').send();
}

@Injectable()
class GoogleLogin implements SignInAvailability {
  constructor(@Inject(optionsToken) private readonly options: Options) {
    enableNonRepudiationChecks(options.config);
  }
  canStart() {
    return this.options.attempts.canStart();
  }
  async start(destination: LoginDestination) {
    const state = randomState(), nonce = randomNonce(), verifier = randomPKCECodeVerifier();
    const location = buildAuthorizationUrl(this.options.config, {
      redirect_uri: new URL(route + '/callback', this.options.origin).href,
      response_type: 'code', scope: 'openid email', state, nonce, code_challenge_method: 'S256',
      code_challenge: await calculatePKCECodeChallenge(verifier),
    });
    const handle = await this.options.attempts.reserve({ state, nonce, verifier, destination: destination.next || 'checkin' });
    if (!handle) return;
    return { location, handle };
  }
  async finish(handles: string[], params: URLSearchParams): Promise<LoginResult> {
    const attempt = await this.options.attempts.consume(handles, params.getAll('state'));
    // The database may allow destinations this server does not handle yet.
    if (!attempt || !Object.hasOwn(destinations, attempt.destination)) {
      return { failure: { outcome: 'invalid', reason: 'transaction' } };
    }
    const destination = destinations[attempt.destination];
    // The library calls these unsupported flows, but only a forged callback carries them here.
    if (params.has('id_token') || params.has('token')) return { destination, failure: { outcome: 'invalid', reason: 'validation' } };
    const url = new URL(route + '/callback', this.options.origin);
    url.search = params.toString();
    const exchange = await authorizationCodeGrant(this.options.config, url, {
      expectedState: attempt.state, expectedNonce: attempt.nonce, pkceCodeVerifier: attempt.verifier,
    }).then(
      tokens => ({ claims: tokens.claims() }),
      (error: unknown) => ({ failure: classify(error, params) }),
    );
    if ('failure' in exchange) return exchange.failure === 'cancelled' ? { destination } : { destination, failure: exchange.failure };
    const { claims } = exchange;
    if (!claims?.sub) return { destination, failure: { outcome: 'invalid', reason: 'validation' } };
    try {
      const identity = { issuer: claims.iss, subject: claims.sub };
      return { sessionCookie: await this.options.verified(identity, verifiedEmail(claims)), destination };
    } catch {
      return { destination, failure: { outcome: 'error', reason: 'identity_delivery' } };
    }
  }
}

// Nest's default handler logs an unexpected error's message and stack, which may hold personal data.
@Catch()
class PrivateFailureFilter implements ExceptionFilter {
  constructor(@Inject(optionsToken) private readonly options: Options) {}
  catch(_: unknown, host: ArgumentsHost) {
    fail(host.switchToHttp().getResponse<FastifyReply>(), this.options.report, { outcome: 'error', reason: 'unexpected' });
  }
}

@Controller(route)
@UseFilters(PrivateFailureFilter)
class GoogleLoginController {
  constructor(
    @Inject(GoogleLogin) private readonly login: GoogleLogin,
    @Inject(optionsToken) private readonly options: Options,
  ) {}
  @Get()
  async start(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    const destination = loginDestination(req.url);
    if (!destination) return fail(res, this.options.report, { outcome: 'invalid', reason: 'destination' });
    const attempt = await this.login.start(destination);
    if (!attempt) return fail(res, this.options.report, { outcome: 'unavailable', reason: 'capacity' });
    return res.header('Cache-Control', 'no-store').header('Set-Cookie',
      cookieName + '=' + attempt.handle + '; ' + cookieAttrs + '; Max-Age=' + lifetimeSeconds).redirect(attempt.location.href, 302);
  }
  @Get('callback')
  async callback(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    const cookies = req.headers.cookie?.split(';').map(c => c.trim()).filter(c => c.startsWith(cookieName + '='));
    const handles = cookies?.map(c => c.slice(cookieName.length + 1)) ?? [];
    const query = new URL(req.url, 'https://checkin.invalid').searchParams;
    const result = await this.login.finish(handles, query);
    const clearAttempt = () => res.header('Cache-Control', 'no-store').header('Set-Cookie', cookieName + '=; ' + cookieAttrs + '; Max-Age=0');
    if ('failure' in result) {
      if (!result.destination || !('failed' in result.destination)) return fail(res, this.options.report, result.failure);
      this.options.report(result.failure);
      return clearAttempt().redirect(result.destination.failed, 302);
    }
    clearAttempt();
    if (!result.sessionCookie) return res.redirect(result.destination.canceled, 302);
    return res.header('Set-Cookie', result.sessionCookie).redirect(result.destination.done, 302);
  }
}

@Module({})
export class GoogleLoginModule {
  static register(options: Options) {
    return { module: GoogleLoginModule, controllers: [GoogleLoginController], exports: [SignInAvailability],
      providers: [GoogleLogin, { provide: optionsToken, useValue: options }, { provide: SignInAvailability, useExisting: GoogleLogin }] };
  }
}
