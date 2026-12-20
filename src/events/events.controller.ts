import { ENTRY_SOURCES, type Entry } from './entry';
import { Transform, type TransformFnParams } from 'class-transformer';
import { CTA_IDS, type CtaId } from './interactions';
import { ACQUISITION_SOURCES, PUBLIC_LANDING_PATTERN } from './acquisition';
import {
  TAG_HELPER_ACTIONS,
  TAG_HELPER_PATH,
  type TagHelperAction,
} from './tag-helper';
import {
  TAG_GENERATOR_ACTIONS,
  TAG_GENERATOR_PATH,
  type TagGeneratorAction,
} from './tag-generator';
import {
  CASE_TOOL_ACTIONS,
  CASE_TOOL_PATHS,
  type CaseToolAction,
} from './case-tool';
import { classifyTraffic } from './traffic';
import {
  Body,
  Controller,
  Get,
  Headers,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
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
  @IsOptional() @IsUUID('4') declare entryId?: string;
  @IsOptional() @IsIn(ENTRY_SOURCES) declare entrySource?: string;
  @IsUUID() visitorId!: string;
  @MaxLength(200)
  @Matches(PUBLIC_LANDING_PATTERN)
  path!: string;
  @IsIn(ACQUISITION_SOURCES) source!: string;
  @IsOptional()
  @IsString()
  @MaxLength(200)
  @Matches(PUBLIC_LANDING_PATTERN)
  landingPath?: string;
  // Preserve the submitted type. Implicit conversion turns 'false' into true.
  @Transform(
    (params: TransformFnParams): unknown =>
      (params.obj as { internal?: unknown }).internal,
    { toClassOnly: true },
  )
  @IsOptional()
  @IsBoolean()
  internal?: boolean;
}
function visitEntry(dto: VisitDto): [Entry] | [] {
  return dto.entryId && dto.entrySource
    ? [{ entryId: dto.entryId, entrySource: dto.entrySource }]
    : [];
}
export class CtaDto extends VisitDto {
  @IsIn(CTA_IDS) cta!: CtaId;
}
export class TagHelperDto extends VisitDto {
  @IsIn([TAG_HELPER_PATH]) declare path: string;
  @IsIn(TAG_HELPER_ACTIONS) action!: TagHelperAction;
}
export class TagGeneratorDto extends VisitDto {
  @IsIn([TAG_GENERATOR_PATH]) declare path: string;
  @IsIn(TAG_GENERATOR_ACTIONS) action!: TagGeneratorAction;
}
export class CaseToolDto extends VisitDto {
  @IsIn(CASE_TOOL_PATHS) declare path: string;
  @IsIn(CASE_TOOL_ACTIONS) action!: CaseToolAction;
}
class ReportViewedDto {
  @IsUUID() projectId!: string;
}
@Controller()
export class EventsController {
  constructor(private events: EventsService) {}
  @Post('events/visit')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  visit(@Body() dto: VisitDto, @Headers('user-agent') userAgent?: string) {
    return this.events.visit(
      dto.visitorId,
      dto.path,
      dto.source,
      dto.landingPath,
      dto.internal,
      classifyTraffic(userAgent),
      ...visitEntry(dto),
    );
  }
  @Post('events/demo-preview')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  demo(@Body() dto: VisitDto, @Headers('user-agent') userAgent?: string) {
    return this.events.demoPreview(
      dto.visitorId,
      dto.path,
      dto.source,
      dto.landingPath,
      dto.internal,
      classifyTraffic(userAgent),
      ...visitEntry(dto),
    );
  }
  @Post('events/cta')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  cta(@Body() dto: CtaDto, @Headers('user-agent') userAgent?: string) {
    return this.events.cta(
      dto.visitorId,
      dto.path,
      dto.source,
      dto.cta,
      dto.landingPath,
      dto.internal,
      classifyTraffic(userAgent),
      ...visitEntry(dto),
    );
  }
  @Post('events/tag-helper')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  tagHelper(
    @Body() dto: TagHelperDto,
    @Headers('user-agent') userAgent?: string,
  ) {
    return this.events.tagHelper(
      dto.visitorId,
      dto.path,
      dto.source,
      dto.action,
      dto.landingPath,
      dto.internal,
      classifyTraffic(userAgent),
      ...visitEntry(dto),
    );
  }
  @Post('events/tag-generator')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  tagGenerator(
    @Body() dto: TagGeneratorDto,
    @Headers('user-agent') userAgent?: string,
    // Preserve repeated parameters as arrays so the allowlist rejects them.
    @Query('mode') mode?: unknown,
  ) {
    return this.events.tagGenerator(
      dto.visitorId,
      dto.path,
      dto.source,
      dto.action,
      dto.landingPath,
      dto.internal,
      classifyTraffic(userAgent),
      mode,
      ...visitEntry(dto),
    );
  }
  @Post('events/case-tool')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  caseTool(
    @Body() dto: CaseToolDto,
    @Headers('user-agent') userAgent: string | undefined,
    @Query('mode') mode: unknown,
  ) {
    return this.events.caseTool(
      dto.visitorId,
      dto.path,
      dto.source,
      dto.action,
      mode,
      dto.landingPath,
      dto.internal,
      classifyTraffic(userAgent),
      ...visitEntry(dto),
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
