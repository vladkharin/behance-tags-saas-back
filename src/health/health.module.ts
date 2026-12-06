import { Module } from '@nestjs/common';
import { HealthController } from './health.controller';
import { PrismaModule } from '../prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { ScraperModule } from '../scraper/scraper.module';
import { OperationsService } from './operations.service';
import { AdminGuard } from '../admin/guards/admin.guard';
@Module({
  imports: [PrismaModule, AuthModule, ScraperModule],
  providers: [OperationsService, AdminGuard],
  controllers: [HealthController],
})
export class HealthModule {}
