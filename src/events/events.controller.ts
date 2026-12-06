import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { IsUUID, IsIn, Matches, MaxLength } from 'class-validator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AdminGuard } from '../admin/guards/admin.guard';
import { CurrentUser } from '../common/decorators/user.decorator';
import { Throttle } from '@nestjs/throttler';
import { EventsService } from './events.service';
class VisitDto {
  @IsUUID() visitorId!: string;
  @MaxLength(200)
  @Matches(
    /^\/(?:tags(?:\/[a-z0-9-]+)?|guides(?:\/[a-z0-9-]+)?|plans|help|demo|auth)?$/,
  )
  path!: string;
  @IsIn(['direct', 'google', 'yandex', 'referral']) source!: string;
}
class ReportViewedDto {
  @IsUUID() projectId!: string;
}
@Controller()
export class EventsController {
  constructor(private events: EventsService) {}
  @Post('events/visit')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  visit(@Body() dto: VisitDto) {
    return this.events.visit(dto.visitorId, dto.path, dto.source);
  }
  @Post('events/report-viewed')
  @UseGuards(JwtAuthGuard)
  report(@CurrentUser('id') userId: string, @Body() dto: ReportViewedDto) {
    return this.events.reportViewed(userId, dto.projectId);
  }
  @Get('admin/funnel')
  @UseGuards(JwtAuthGuard, AdminGuard)
  funnel() {
    return this.events.funnel();
  }
}
