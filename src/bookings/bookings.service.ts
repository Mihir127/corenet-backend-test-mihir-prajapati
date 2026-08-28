import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { BookingStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../common/audit/audit.service';
import { ServicesService } from '../services/services.service';
import { CreateBookingDto } from './dto/create-booking.dto';

const VALID_TRANSITIONS: Record<BookingStatus, BookingStatus[]> = {
  PENDING: [BookingStatus.CONFIRMED, BookingStatus.CANCELLED],
  CONFIRMED: [BookingStatus.COMPLETED, BookingStatus.NO_SHOW, BookingStatus.CANCELLED],
  CANCELLED: [],
  COMPLETED: [],
  NO_SHOW: [],
};

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

@Injectable()
export class BookingsService {
  constructor(
    private prisma: PrismaService,
    private servicesService: ServicesService,
    private audit: AuditService,
  ) {}

  /**
   * Computes free slots for a given service and date by taking the owner's
   * recurring Availability windows for that day-of-week and subtracting any
   * slot that already has an active (PENDING/CONFIRMED) booking, plus any
   * slot in the past.
   */
  async getAvailableSlots(serviceId: string, dateStr: string) {
    if (!dateStr || isNaN(new Date(dateStr).getTime())) {
      throw new BadRequestException('A valid ?date=YYYY-MM-DD query parameter is required');
    }

    const service = await this.servicesService.findOne(serviceId);
    const date = new Date(`${dateStr}T00:00:00.000Z`);
    const dayOfWeek = date.getUTCDay();

    const windows = await this.prisma.availability.findMany({ where: { serviceId, dayOfWeek, deletedAt: null } });
    if (windows.length === 0) return [];

    const dayStart = new Date(`${dateStr}T00:00:00.000Z`);
    const dayEnd = new Date(`${dateStr}T23:59:59.999Z`);

    const existingBookings = await this.prisma.booking.findMany({
      where: {
        serviceId,
        startTime: { gte: dayStart, lte: dayEnd },
        status: { in: [BookingStatus.PENDING, BookingStatus.CONFIRMED] },
      },
      select: { startTime: true },
    });
    const bookedTimes = new Set(existingBookings.map((b) => b.startTime.toISOString()));

    const slots: string[] = [];
    for (const window of windows) {
      const [startH, startM] = window.startTime.split(':').map(Number);
      const [endH, endM] = window.endTime.split(':').map(Number);

      let cursor = new Date(`${dateStr}T00:00:00.000Z`);
      cursor.setUTCHours(startH, startM, 0, 0);
      const windowEnd = new Date(`${dateStr}T00:00:00.000Z`);
      windowEnd.setUTCHours(endH, endM, 0, 0);

      while (cursor.getTime() + service.durationMinutes * 60000 <= windowEnd.getTime()) {
        const iso = cursor.toISOString();
        if (!bookedTimes.has(iso) && cursor.getTime() > Date.now()) {
          slots.push(iso);
        }
        cursor = new Date(cursor.getTime() + service.durationMinutes * 60000);
      }
    }

    return slots;
  }

  /**
   * Creates a booking.
   *
   * The `findFirst` active-booking check below is only a fast-path UX
   * convenience — it gives a clean 409 for the common non-concurrent case
   * without needing to wait for a DB round-trip failure. It is NOT what
   * makes this safe under concurrency: two requests can both pass that
   * check simultaneously. The actual guarantee is the partial unique index
   * `Booking_active_slot_key` on (serviceId, startTime) WHERE status IN
   * ('PENDING','CONFIRMED') — see the migration for details. When two
   * customers race for the same slot, Postgres serializes the two INSERTs
   * and the loser raises a Prisma P2002 error, which we translate into a
   * 409 Conflict here. Scoping the index to active statuses (instead of a
   * plain unique constraint on all rows) also means a slot correctly
   * becomes bookable again after its booking is cancelled.
   */
  async create(customerId: string, dto: CreateBookingDto) {
    const service = await this.servicesService.findOne(dto.serviceId);
    const startTime = new Date(dto.startTime);

    if (isNaN(startTime.getTime())) throw new BadRequestException('Invalid startTime');
    if (startTime.getTime() <= Date.now()) throw new BadRequestException('Cannot book a past date/time');

    const dayOfWeek = startTime.getUTCDay();
    const windows = await this.prisma.availability.findMany({
      where: { serviceId: service.id, dayOfWeek, deletedAt: null },
    });

    const timeStr = `${pad(startTime.getUTCHours())}:${pad(startTime.getUTCMinutes())}`;
    const endTime = new Date(startTime.getTime() + service.durationMinutes * 60000);
    const endTimeStr = `${pad(endTime.getUTCHours())}:${pad(endTime.getUTCMinutes())}`;

    const withinWindow = windows.some((w) => timeStr >= w.startTime && endTimeStr <= w.endTime);
    if (!withinWindow) {
      throw new BadRequestException('Requested time is outside the service availability window');
    }

    const activeBooking = await this.prisma.booking.findFirst({
      where: {
        serviceId: service.id,
        startTime,
        status: { in: [BookingStatus.PENDING, BookingStatus.CONFIRMED] },
      },
    });
    if (activeBooking) {
      throw new ConflictException('This slot has already been booked');
    }

    try {
      const booking = await this.prisma.booking.create({
        data: {
          serviceId: service.id,
          customerId,
          startTime,
          endTime,
          status: BookingStatus.CONFIRMED,
        },
      });
      await this.audit.log({
        action: 'BOOKING_CREATED',
        entityType: 'Booking',
        entityId: booking.id,
        actorId: customerId,
        metadata: { serviceId: service.id, startTime: startTime.toISOString() },
      });
      return booking;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException('This slot has just been booked by someone else');
      }
      throw e;
    }
  }

  findMineAsCustomer(customerId: string) {
    return this.prisma.booking.findMany({
      where: { customerId },
      include: { service: true },
      orderBy: { startTime: 'desc' },
    });
  }

  findMineAsOwner(ownerId: string) {
    return this.prisma.booking.findMany({
      where: { service: { ownerId } },
      include: { service: true, customer: { select: { id: true, name: true, email: true } } },
      orderBy: { startTime: 'desc' },
    });
  }

  async cancel(id: string, customerId: string) {
    const booking = await this.getOr404(id);
    if (booking.customerId !== customerId) throw new ForbiddenException('Not your booking');
    this.assertTransition(booking.status, BookingStatus.CANCELLED);
    const updated = await this.prisma.booking.update({ where: { id }, data: { status: BookingStatus.CANCELLED } });
    await this.audit.log({
      action: 'BOOKING_CANCELLED',
      entityType: 'Booking',
      entityId: id,
      actorId: customerId,
      metadata: { previousStatus: booking.status },
    });
    return updated;
  }

  async updateStatus(id: string, ownerId: string, status: BookingStatus) {
    const booking = await this.getOr404(id);
    await this.servicesService.assertOwnership(booking.serviceId, ownerId);
    this.assertTransition(booking.status, status);
    const updated = await this.prisma.booking.update({ where: { id }, data: { status } });
    await this.audit.log({
      action: 'BOOKING_STATUS_UPDATED',
      entityType: 'Booking',
      entityId: id,
      actorId: ownerId,
      metadata: { previousStatus: booking.status, newStatus: status },
    });
    return updated;
  }

  private async getOr404(id: string) {
    const booking = await this.prisma.booking.findUnique({ where: { id } });
    if (!booking) throw new NotFoundException('Booking not found');
    return booking;
  }

  private assertTransition(current: BookingStatus, next: BookingStatus) {
    const allowed = VALID_TRANSITIONS[current] || [];
    if (!allowed.includes(next)) {
      throw new BadRequestException(`Cannot transition booking from ${current} to ${next}`);
    }
  }
}
