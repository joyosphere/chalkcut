import 'reflect-metadata';
import { listMemberClips, openMemberMedia } from '@chalkcut/clip-library/server/member-clips';
import {
  Catch, Controller, Get, Header, Inject, Injectable, Module, Optional, Post, Req, Res, UnauthorizedException, UseFilters, UseGuards,
  type ArgumentsHost, type DynamicModule, type CanActivate, type ExceptionFilter, type ExecutionContext,
} from '@nestjs/common';
import { APP_FILTER, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { checkinSessions } from './checkin-session.js';
import { type ClipMedia, sendClipMedia } from './clip-media.js';
import { DevLoginModule } from './dev-login.js';
import { installClipReceipts, type ReceiptOptions } from './engine-clip-receipts.js';
import { EngineStickersModule, type VerifyEngineToken } from './engine-stickers.js';
import { GoogleLoginModule, type GoogleLoginSettings } from './google-login.js';
import { loginAttempts } from './login-attempts.js';
import { installNfcTrial, type NfcTrial } from './nfc-checkin/issue-request.js';
import { installSessionLogout } from './session-logout.js';
import { SignInAvailability } from './types.js';

export { deviceBearer, deviceTokenVerifier } from './device-token.js';
export { issueStickerLabel } from './issue-sticker-label.js';

type Registration = ReceiptOptions & {
  db: Pool; codes?: ReadonlySet<string>; now: () => Date;
  verifyEngineToken?: VerifyEngineToken;
  openClipMedia?: (key: string) => Promise<ClipMedia>;
};
type Options<Identity> = Registration & {
  gym: string;
  authenticate: (headers: FastifyRequest['headers']) => Promise<Identity | undefined>;
};
type Renew = (authorized?: (client: PoolClient) => Promise<boolean>) => Promise<string[] | undefined>;
type ClaimOwner = { source: 'session'; userId: string; logoutContext: string; renew: Renew }
  | { source: 'generic'; value: string };
const OPTIONS = Symbol('check-in options');
type Request = FastifyRequest<{ Body: { code?: unknown } }> & { owner: ClaimOwner };

@Injectable()
class IdentityGuard implements CanActivate {
  constructor(
    @Inject(OPTIONS) private readonly options: Options<ClaimOwner>,
    @Optional() @Inject(SignInAvailability) private readonly signIn?: SignInAvailability,
  ) {}
  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<Request>();
    const owner = await this.options.authenticate(req.headers);
    if (!owner) {
      if (req.method === 'GET' && ctx.getClass() === SessionController) {
        const enabled = await this.signIn?.canStart(req.socket.localAddress);
        ctx.switchToHttp().getResponse<FastifyReply>().header('X-Sign-In', enabled ? 'enabled' : 'disabled');
      }
      throw new UnauthorizedException();
    }
    req.owner = owner;
    return true;
  }
}

@Catch(UnauthorizedException)
class EmptyUnauthorizedResponse implements ExceptionFilter {
  catch(_: UnauthorizedException, ctx: ArgumentsHost) {
    ctx.switchToHttp().getResponse<FastifyReply>().code(401).header('Cache-Control', 'no-store').send();
  }
}

type CheckInClaimOutcome = 'unknown' | 'claimed' | 'taken';

@Injectable()
class CheckInService {
  constructor(@Inject(OPTIONS) private readonly options: Options<ClaimOwner>) {}
  async claim(identity: ClaimOwner, code: unknown): Promise<CheckInClaimOutcome> {
    const { codes, db, gym, now } = this.options;
    if (typeof code !== 'string') return 'unknown';
    // Only the isolated generic registration tests can supply preprinted codes.
    const generic = identity.source === 'generic';
    if (generic ? !codes?.has(code) : !/^[0-9a-f]{32}$/.test(code)) return 'unknown';
    const [owner, userId] = generic ? [identity.value, null] : [identity.userId, identity.userId];
    const result = await db.query<{ eligible: boolean; claimed: boolean }>(
      `WITH venue AS (
         SELECT id, ($2::timestamptz AT TIME ZONE 'Asia/Seoul')::date AS day FROM gyms WHERE slug = $1
       ),
       eligible AS (
         SELECT id, day FROM venue
         WHERE $6::boolean OR EXISTS (
           SELECT FROM issued_sticker_labels
           WHERE gym_id = venue.id AND issued_on = venue.day AND qr_code = $3 AND issued_at <= $2::timestamptz
         )
       ),
       claim AS (
         INSERT INTO sticker_claims (gym_id, registered_on, registered_at, code, owner, owner_user_id)
         SELECT id, day, $2::timestamptz, $3, $4, $5 FROM eligible
         ON CONFLICT (gym_id, registered_on, code) DO NOTHING
         RETURNING 1
       )
       SELECT EXISTS (SELECT FROM eligible) AS eligible, EXISTS (SELECT FROM claim) AS claimed`,
      [gym, now().toISOString(), code, owner, userId, generic],
    );
    const { eligible, claimed } = result.rows[0];
    if (!eligible) return 'unknown';
    return claimed ? 'claimed' : 'taken';
  }
}

const claimStatus = {
  unknown: 404,
  claimed: 201,
  taken: 409,
} satisfies Record<CheckInClaimOutcome, number>;

@Controller('api')
@UseGuards(IdentityGuard)
class CheckInController {
  constructor(@Inject(CheckInService) private readonly service: CheckInService) {}
  @Post('check-in')
  async register(@Req() req: Request, @Res() reply: FastifyReply) {
    const outcome = await this.service.claim(req.owner, req.body?.code);
    if (outcome === 'claimed' && req.owner.source === 'session') {
      const cookies = await req.owner.renew();
      if (cookies) reply.header('Set-Cookie', cookies);
    }
    return reply.code(claimStatus[outcome]).send();
  }
}

// Session lookup can fail before the controller runs. Never log or send database details.
@Catch()
class SessionFailure implements ExceptionFilter {
  catch(error: unknown, ctx: ArgumentsHost) {
    const status = error instanceof UnauthorizedException ? 401 : 500;
    ctx.switchToHttp().getResponse<FastifyReply>().code(status).header('Cache-Control', 'no-store').send();
  }
}

// Reports session validity and, on 401 only, whether sign-in is available. Never identifies the member.
@Controller('api')
@UseGuards(IdentityGuard)
@UseFilters(SessionFailure)
class SessionController {
  @Get('session')
  check(@Req() req: Request, @Res() reply: FastifyReply) {
    if (req.owner.source === 'session' && req.headers['x-checkin-action'] === 'sign-out-bound') {
      reply.header('X-Logout-Context', req.owner.logoutContext);
    }
    return reply.code(204).header('Cache-Control', 'no-store').send();
  }
}

async function memberHome({ db, now }: Registration, userId: string) {
  const { rows: [visit] } = await db.query<{ slug: string }>(
    `SELECT g.slug FROM (
       SELECT gym_id, registered_at AS visited_at FROM sticker_claims WHERE owner_user_id = $1
       UNION ALL
       SELECT gym_id, issued_at FROM sticker_issuances WHERE user_id = $1
     ) v JOIN gyms g ON g.id = v.gym_id
     WHERE isfinite(v.visited_at) AND v.visited_at <= $2
     ORDER BY v.visited_at DESC, g.slug ASC LIMIT 1`,
    [userId, now()],
  );
  if (!visit) return { lastGym: null, previews: [] };
  const clips = await listMemberClips({ db, now }, userId);
  const previews = clips.slice(0, 2).map(({ id, status }) => ({ id, status }));
  return { lastGym: visit.slug, previews };
}

@Controller('api')
@UseGuards(IdentityGuard)
@UseFilters(SessionFailure)
class MemberClipsController {
  constructor(@Inject(OPTIONS) private readonly options: Registration) {}
  @Get('home')
  @Header('Cache-Control', 'no-store')
  async home(@Req() req: Request) {
    if (req.owner.source !== 'session') throw new UnauthorizedException();
    return memberHome(this.options, req.owner.userId);
  }

  @Get('clips')
  @Header('Cache-Control', 'no-store')
  async list(@Req() req: Request) {
    if (req.owner.source !== 'session') throw new UnauthorizedException();
    return { clips: await listMemberClips(this.options, req.owner.userId) };
  }

  @Get('clips/media')
  async media(@Req() req: Request, @Res() reply: FastifyReply) {
    if (req.owner.source !== 'session') throw new UnauthorizedException();
    reply.header('Cache-Control', 'no-store');
    const params = new URL(req.url, 'https://checkin.invalid').searchParams;
    const id = params.get('id'), use = params.get('use');
    if (params.size !== 2 || !id?.trim() || id.includes('\0') ||
      (use !== 'thumbnail' && use !== 'playback' && use !== 'download')) return reply.code(400).send();
    const result = await openMemberMedia(this.options, req.owner.userId, id, use);
    if (result.status !== 'ready') return reply.code(result.status === 'denied' ? 404 : 503).send();
    const { renew } = req.owner;
    return sendClipMedia(reply, use, result.media, async () => {
      const cookies = use !== 'thumbnail' && await renew(result.stillAuthorized);
      if (!cookies) return result.stillAuthorized();
      reply.raw.setHeader('Set-Cookie', cookies);
      return true;
    });
  }
}

@Module({})
class CheckInModule {}
type Login = { sessionSeconds: number } & (GoogleLoginSettings | { dev: true });
export async function buildApi(options: Registration & { gym?: string; login: Login; nfcTrial?: NfcTrial }) {
  const { db, now, gym = 'theclimb-seongsu', login } = options;
  const sessions = checkinSessions(db, now, login.sessionSeconds);
  const app = await createCheckIn({ db, now, gym, verifyEngineToken: options.verifyEngineToken, openClipMedia: options.openClipMedia,
    verifyClipWriter: options.verifyClipWriter, lookupClipStorage: options.lookupClipStorage,
    async authenticate(headers) {
      const owner = await sessions.owner(headers.cookie);
      return owner ? { source: 'session', ...owner, renew: authorized => sessions.renew(headers.cookie, authorized) } : undefined;
    },
  }, ['dev' in login ? DevLoginModule.register(sessions.issue)
    : GoogleLoginModule.register({ ...login, attempts: loginAttempts(db, () => now().getTime()), verified: sessions.issueLogin })]);
  if (options.nfcTrial && !('dev' in login)) {
    installNfcTrial(app.getHttpAdapter().getInstance(), { db, now, gym, origin: login.origin, owner: sessions.owner }, options.nfcTrial);
  }
  installSessionLogout(app.getHttpAdapter().getInstance(), 'dev' in login ? 'dev' : login.origin, sessions.end);
  return app;
}

export function buildRegistrationApi(registration: Options<string>, imports: DynamicModule[] = []) {
  return createCheckIn({ ...registration,
    async authenticate(headers) {
      const value = await registration.authenticate(headers);
      return value ? { source: 'generic', value } : undefined;
    },
  }, imports);
}

async function createCheckIn(
  { verifyEngineToken, verifyClipWriter, lookupClipStorage, ...registration }: Options<ClaimOwner>, imports: DynamicModule[],
) {
  if (verifyEngineToken) {
    const { db, now } = registration;
    imports = [...imports, EngineStickersModule.register({ db, now, verifyEngineToken })];
  }
  const app = await NestFactory.create<NestFastifyApplication>({
    module: CheckInModule, imports, controllers: [CheckInController, SessionController, MemberClipsController],
    providers: [CheckInService, { provide: OPTIONS, useValue: registration },
      { provide: APP_FILTER, useClass: EmptyUnauthorizedResponse }],
  }, new FastifyAdapter(), { bodyParser: false, logger: false, abortOnError: false });
  if (verifyClipWriter && lookupClipStorage) {
    const { db, now } = registration;
    installClipReceipts(app.getHttpAdapter().getInstance(), { db, now, verifyClipWriter, lookupClipStorage });
  }
  return app;
}
