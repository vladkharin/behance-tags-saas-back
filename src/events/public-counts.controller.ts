import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Header,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { PrismaService } from '../prisma/prisma.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AdminGuard } from '../admin/guards/admin.guard';
import { classifyTraffic } from './traffic';
import { increment, publicReport } from './public-counts';

@Controller()
export class PublicCountsController {
  constructor(private readonly db: PrismaService) {}

  @Post('events/count')
  @HttpCode(204)
  @Throttle({ default: { limit: 90, ttl: 60000 } })
  async count(
    @Body() body: unknown,
    @Headers() headers: Record<string, string | undefined>,
  ) {
    if (
      headers.origin !== 'https://beranked.domcraft.digital' ||
      headers.authorization ||
      /prefetch|prerender/i.test(
        [headers.purpose, headers['sec-purpose'], headers['x-purpose']].join(
          ' ',
        ),
      ) ||
      /preview|substackbot|linkexpander/i.test(headers['user-agent'] ?? '') ||
      headers['x-beranked-qa'] ||
      (headers['sec-fetch-site'] &&
        headers['sec-fetch-site'] !== 'same-origin') ||
      classifyTraffic(headers['user-agent']) !== 'browser'
    )
      return;
    const signal = headers['x-beranked-interaction'];
    if (signal !== undefined && signal !== '1') return;
    // Unmarked clients can only contribute to the old, isolated series.
    await increment(this.db, body, new Date(), signal === '1');
  }

  @Get('admin/public-counts')
  @UseGuards(JwtAuthGuard, AdminGuard)
  @Header('Cache-Control', 'private, no-store')
  report() {
    return publicReport(this.db);
  }
}
