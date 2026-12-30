import { Controller, Get, Inject, Module, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { loginDestination } from './login-destination.js';
import { SignInAvailability, type VerifiedIdentity } from './types.js';

// Local development only: the server mounts it in AUTH_MODE=dev, which it accepts only for a loopback PUBLIC_ORIGIN.
// It also answers only connections made to a loopback address, so a load balancer in front of a task never reaches it.
const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const local = { canStart: address => loopback.has(address ?? '') } satisfies SignInAvailability;

export function isDevOrigin({ headers, protocol, socket }: FastifyRequest) {
  if (!local.canStart(socket.localAddress)) return false;
  const defaultPort = protocol === 'https' ? 443 : 80;
  const port = socket.localPort === defaultPort ? '' : `:${socket.localPort}`;
  return ['localhost', '127.0.0.1', '[::1]'].some(host =>
    headers.host === host + port && headers.origin === `${protocol}://${host}${port}`);
}

const route = '/api/gyms/theclimb-seongsu/auth';
const issuer = 'urn:chalkcut:dev-login';
const members = new Map([['a', 'member-a'], ['b', 'member-b']]);
const picker = (next: string) => '<!doctype html><meta charset="utf-8"><title>Dev sign-in</title><h1>Dev sign-in</h1>' +
  `<p><a href="?${next}member=a">Sign in as member A</a></p><p><a href="?${next}member=b">Sign in as member B</a></p>`;
const issueToken = Symbol('dev login session');

@Controller(route)
class DevLoginController {
  constructor(@Inject(issueToken) private readonly issue: (identity: VerifiedIdentity) => Promise<string>) {}
  // In dev mode the Google login route carries the fixed destination to the member picker instead.
  @Get('google')
  start(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    if (!local.canStart(req.socket.localAddress)) return res.code(404).send();
    res.header('Cache-Control', 'no-store');
    const destination = loginDestination(req.url);
    if (!destination) return res.code(400).send();
    const query = destination.next ? `?next=${destination.next}` : '';
    return res.redirect(`${route}/dev${query}`, 302);
  }
  @Get('dev')
  async signIn(@Req() req: FastifyRequest, @Query('member') member: unknown, @Res() res: FastifyReply) {
    if (!local.canStart(req.socket.localAddress)) return res.code(404).send();
    res.header('Cache-Control', 'no-store');
    const destination = loginDestination(req.url);
    if (!destination) return res.code(400).send();
    if (member === undefined) return res.type('text/html; charset=utf-8').send(picker(destination.next && `next=${destination.next}&amp;`));
    const subject = typeof member === 'string' ? members.get(member) : undefined;
    if (!subject) return res.code(400).send();
    // The same member lookup and session cookie as a verified Google login, then the same destination.
    return res.header('Set-Cookie', await this.issue({ issuer, subject })).redirect(destination.done, 302);
  }
}

@Module({})
export class DevLoginModule {
  static register(issue: (identity: VerifiedIdentity) => Promise<string>) {
    return { module: DevLoginModule, controllers: [DevLoginController], exports: [SignInAvailability],
      providers: [{ provide: issueToken, useValue: issue }, { provide: SignInAvailability, useValue: local }] };
  }
}
