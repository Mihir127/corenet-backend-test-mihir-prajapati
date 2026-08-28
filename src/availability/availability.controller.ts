import { Body, Controller, Delete, Get, Param, Post, UseGuards } from '@nestjs/common';
import { Role } from '@prisma/client';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { AvailabilityService } from './availability.service';
import { CreateAvailabilityDto } from './dto/create-availability.dto';

interface AuthUser {
  id: string;
  role: Role;
}

@Controller()
export class AvailabilityController {
  constructor(private availabilityService: AvailabilityService) {}

  @Post('services/:id/availability')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.OWNER)
  create(@Param('id') serviceId: string, @CurrentUser() user: AuthUser, @Body() dto: CreateAvailabilityDto) {
    return this.availabilityService.create(serviceId, user.id, dto);
  }

  @Get('services/:id/availability')
  findByService(@Param('id') serviceId: string) {
    return this.availabilityService.findByService(serviceId);
  }

  @Delete('availability/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.OWNER)
  remove(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.availabilityService.remove(id, user.id);
  }
}
