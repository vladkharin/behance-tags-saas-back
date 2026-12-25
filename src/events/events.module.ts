import { PublicCountsController } from './public-counts.controller';
import { Global, Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { AdminGuard } from '../admin/guards/admin.guard';
import { EventsService } from './events.service';
import { EventsController } from './events.controller';
@Global()
@Module({
  imports: [PrismaModule, AuthModule],
  providers: [EventsService, AdminGuard],
  controllers: [EventsController, PublicCountsController],
  exports: [EventsService],
})
export class EventsModule {}
