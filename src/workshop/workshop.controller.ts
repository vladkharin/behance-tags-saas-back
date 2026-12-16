import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../common/decorators/user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { WorkshopService } from './workshop.service';

@Controller('workshop')
@UseGuards(JwtAuthGuard)
export class WorkshopController {
  constructor(private readonly service: WorkshopService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@CurrentUser('id') owner: string) {
    return this.service.list(owner);
  }

  @Post('versions')
  @Header('Cache-Control', 'private, no-store')
  save(@CurrentUser('id') owner: string, @Body() data: unknown) {
    return this.service.save(owner, data);
  }

  @Delete('versions/:id')
  @Header('Cache-Control', 'private, no-store')
  remove(@CurrentUser('id') owner: string, @Param('id') id: string) {
    return this.service.remove(owner, id);
  }
}
