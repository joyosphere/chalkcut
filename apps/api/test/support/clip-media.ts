import 'reflect-metadata';
import type { TestContext } from 'node:test';
import { Controller, Get, Module, Res } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyReply } from 'fastify';
import { sendClipMedia, type ClipMedia, type ClipMediaUse } from '../../clip-media.js';

export async function serveMedia(t: TestContext, media: ClipMedia, use: ClipMediaUse = 'playback',
  beforeSend?: (reply: FastifyReply) => void) {
  @Controller()
  class MediaController {
    @Get()
    get(@Res() reply: FastifyReply) {
      beforeSend?.(reply);
      return sendClipMedia(reply, use, media, async () => true);
    }
  }
  @Module({ controllers: [MediaController] })
  class MediaTestModule {}
  const app = await NestFactory.create<NestFastifyApplication>(
    MediaTestModule, new FastifyAdapter(), { bodyParser: false, logger: false, abortOnError: false },
  );
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  return app.getUrl();
}
