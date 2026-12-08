import { Transform, type TransformFnParams } from 'class-transformer';
import { CTA_IDS, type CtaId } from './interactions';
import { ACQUISITION_SOURCES, PUBLIC_LANDING_PATTERN } from './acquisition';
import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import {
  IsUUID,
  IsIn,
  Matches,
  MaxLength,
  IsOptional,
  IsBoolean,
  IsString,
} from 'class-validator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AdminGuard } from '../admin/guards/admin.guard';
import { CurrentUser } from '../common/decorators/user.decorator';
import { Throttle } from '@nestjs/throttler';
import { EventsService } from './events.service';
export class VisitDto {
  @IsUUID() visitorId!: string;
  @MaxLength(200)
  @Matches(
    /^\/(?:tags(?:\/[a-z0-9-]+)?|guides(?:\/[a-z0-9-]+)?|plans|help|demo|auth)?$/,
  )
  path!: string;
  @IsIn(ACQUISITION_SOURCES) source!: string;
  @IsOptional()
  @IsString()
  @MaxLength(200)
  @Matches(PUBLIC_LANDING_PATTERN)
  landingPath?: string;
  @IsOptional() @IsBoolean() internal?: boolean;
}
export class CtaDto extends VisitDto {
  // The global pipe enables implicit conversion: Boolean('false') is true.
  // Preserve the submitted type only for this CTA flag before IsBoolean runs.
  @Transform(
    (params: TransformFnParams): unknown =>
      (params.obj as { internal?: unknown }).internal,
    { toClassOnly: true },
  )
  @IsOptional()
  @IsBoolean()
  declare internal?: boolean;

  @IsIn(CTA_IDS) cta!: CtaId;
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
    return this.events.visit(
      dto.visitorId,
      dto.path,
      dto.source,
      dto.landingPath,
      dto.internal,
    );
  }
  @Post('events/cta')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  cta(@Body() dto: CtaDto) {
    return this.events.cta(
      dto.visitorId,
      dto.path,
      dto.source,
      dto.cta,
      dto.landingPath,
      dto.internal,
    );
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
