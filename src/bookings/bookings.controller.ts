import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Role } from '@prisma/client';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { BookingsService } from './bookings.service';
import { CreateBookingDto } from './dto/create-booking.dto';
import { UpdateBookingStatusDto } from './dto/update-booking-status.dto';

interface AuthUser {
  id: string;
  role: Role;
}

@Controller()
export class BookingsController {
  constructor(private bookingsService: BookingsService) {}

  @Get('services/:id/slots')
  getSlots(@Param('id') serviceId: string, @Query('date') date: string) {
    return this.bookingsService.getAvailableSlots(serviceId, date);
  }

  @Post('bookings')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.CUSTOMER)
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateBookingDto) {
    return this.bookingsService.create(user.id, dto);
  }

  @Get('bookings/me')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.CUSTOMER)
  findMine(@CurrentUser() user: AuthUser) {
    return this.bookingsService.findMineAsCustomer(user.id);
  }

  @Get('bookings/owner')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.OWNER)
  findOwnerBookings(@CurrentUser() user: AuthUser) {
    return this.bookingsService.findMineAsOwner(user.id);
  }

  @Patch('bookings/:id/cancel')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.CUSTOMER)
  cancel(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.bookingsService.cancel(id, user.id);
  }

  @Patch('bookings/:id/status')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.OWNER)
  updateStatus(@Param('id') id: string, @CurrentUser() user: AuthUser, @Body() dto: UpdateBookingStatusDto) {
    return this.bookingsService.updateStatus(id, user.id, dto.status);
  }
}
