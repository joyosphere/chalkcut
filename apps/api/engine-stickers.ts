import 'reflect-metadata';
import {
  Controller, Get, Inject, Injectable, Module, Req, UnauthorizedException, UseGuards,
  type CanActivate, type DynamicModule, type ExecutionContext,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { deviceBearer } from './device-token.js';

// Return the gym bound to a verified engine credential, never a member identity.
export type VerifyEngineToken = (token: string) => Promise<string | undefined>;
type Options = {
  db: Pool;
  now: () => Date;
  verifyEngineToken: VerifyEngineToken;
};
const OPTIONS = Symbol('engine stickers options');
type EngineRequest = FastifyRequest & { engineGym: string };
type ActiveMarkers = { gym: string; registeredOn: string; markerIds: number[] };
const seoulDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
});

@Injectable()
class EngineGuard implements CanActivate {
  constructor(@Inject(OPTIONS) private readonly options: Options) {}
  async canActivate(context: ExecutionContext) {
    const http = context.switchToHttp();
    http.getResponse<FastifyReply>().header('Cache-Control', 'no-store');
    const request = http.getRequest<EngineRequest>();
    const token = deviceBearer(request.raw);
    const gym = token && await this.options.verifyEngineToken(token);
    if (!gym) throw new UnauthorizedException();
    request.engineGym = gym;
    return true;
  }
}

@Injectable()
class EngineStickersService {
  constructor(@Inject(OPTIONS) private readonly options: Options) {}
  async active(gym: string): Promise<ActiveMarkers> {
    const now = this.options.now();
    const registeredOn = seoulDate.format(now);
    const { rows } = await this.options.db.query<{ marker_id: number }>(
      `SELECT l.marker_id FROM sticker_claims c
       JOIN gyms g ON g.id = c.gym_id
       JOIN issued_sticker_labels l
         ON l.gym_id = c.gym_id AND l.issued_on = c.registered_on AND l.qr_code = c.code
       WHERE g.slug = $1 AND c.registered_on = $2::date
         AND c.owner_user_id IS NOT NULL
         AND l.issued_at <= c.registered_at AND c.registered_at <= $3::timestamptz
       ORDER BY l.marker_id`,
      [gym, registeredOn, now.toISOString()],
    );
    return { gym, registeredOn, markerIds: rows.map(row => row.marker_id) };
  }
}

@Controller('api/engine')
@UseGuards(EngineGuard)
class EngineStickersController {
  constructor(@Inject(EngineStickersService) private readonly stickers: EngineStickersService) {}
  @Get('active-stickers')
  active(@Req() request: EngineRequest) {
    return this.stickers.active(request.engineGym);
  }
}

@Module({})
export class EngineStickersModule {
  static register(options: Options): DynamicModule {
    return {
      module: EngineStickersModule, controllers: [EngineStickersController],
      providers: [EngineGuard, EngineStickersService, { provide: OPTIONS, useValue: options }],
    };
  }
}
