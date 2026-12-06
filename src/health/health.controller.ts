import {
  Controller,
  Get,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { OperationsService, bounded } from './operations.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AdminGuard } from '../admin/guards/admin.guard';
@Controller()
export class HealthController {
  constructor(private operations: OperationsService) {}
  @Get('health')
  async check() {
    const result = await this.operations.readiness();
    if (result.status !== 'ok') throw new ServiceUnavailableException(result);
    return result;
  }
  @Get('admin/operations')
  @UseGuards(JwtAuthGuard, AdminGuard)
  details() {
    return bounded(this.operations.details(), 6000);
  }
}
