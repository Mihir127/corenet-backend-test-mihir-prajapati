import { Test } from '@nestjs/testing';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { BookingsService } from '../src/bookings/bookings.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { ServicesService } from '../src/services/services.service';
import { AuditService } from '../src/common/audit/audit.service';

describe('BookingsService', () => {
  let service: BookingsService;
  let prisma: any;
  let servicesService: any;
  let audit: { log: jest.Mock };

  const mockService = { id: 'svc-1', ownerId: 'owner-1', durationMinutes: 30, isActive: true };

  beforeEach(async () => {
    prisma = {
      availability: { findMany: jest.fn() },
      booking: { create: jest.fn(), findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
    };
    servicesService = {
      findOne: jest.fn().mockResolvedValue(mockService),
      assertOwnership: jest.fn(),
    };
    audit = { log: jest.fn().mockResolvedValue(undefined) };

    const module = await Test.createTestingModule({
      providers: [
        BookingsService,
        { provide: PrismaService, useValue: prisma },
        { provide: ServicesService, useValue: servicesService },
        { provide: AuditService, useValue: audit },
      ],
    }).compile();

    service = module.get(BookingsService);
  });

  it('rejects booking a time in the past', async () => {
    const past = new Date(Date.now() - 3600000).toISOString();
    await expect(service.create('cust-1', { serviceId: 'svc-1', startTime: past })).rejects.toThrow(
      BadRequestException,
    );
  });

  it('rejects booking outside the availability window', async () => {
    prisma.availability.findMany.mockResolvedValue([]); // no windows for that day at all
    const future = new Date(Date.now() + 3600000 * 24).toISOString();
    await expect(service.create('cust-1', { serviceId: 'svc-1', startTime: future })).rejects.toThrow(
      BadRequestException,
    );
  });

  it('rejects booking a slot that already has an active booking (fast-path check)', async () => {
    const future = new Date(Date.now() + 3600000 * 24);
    future.setUTCHours(10, 0, 0, 0);
    prisma.availability.findMany.mockResolvedValue([
      { dayOfWeek: future.getUTCDay(), startTime: '09:00', endTime: '17:00' },
    ]);
    prisma.booking.findFirst.mockResolvedValue({ id: 'existing-booking' });

    await expect(
      service.create('cust-1', { serviceId: 'svc-1', startTime: future.toISOString() }),
    ).rejects.toThrow(ConflictException);
    expect(prisma.booking.create).not.toHaveBeenCalled();
  });

  it('converts a Prisma unique-constraint violation into a 409 Conflict (concurrency guarantee)', async () => {
    const future = new Date(Date.now() + 3600000 * 24);
    future.setUTCHours(10, 0, 0, 0);
    prisma.availability.findMany.mockResolvedValue([
      { dayOfWeek: future.getUTCDay(), startTime: '09:00', endTime: '17:00' },
    ]);
    prisma.booking.findFirst.mockResolvedValue(null); // passes the fast-path check...
    prisma.booking.create.mockRejectedValue(
      // ...but loses the race at the database level (partial unique index).
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '5.10.0',
      }),
    );

    await expect(
      service.create('cust-1', { serviceId: 'svc-1', startTime: future.toISOString() }),
    ).rejects.toThrow(ConflictException);
  });

  it('creates a booking and records an audit log entry on success', async () => {
    const future = new Date(Date.now() + 3600000 * 24);
    future.setUTCHours(10, 0, 0, 0);
    prisma.availability.findMany.mockResolvedValue([
      { dayOfWeek: future.getUTCDay(), startTime: '09:00', endTime: '17:00' },
    ]);
    prisma.booking.findFirst.mockResolvedValue(null);
    prisma.booking.create.mockResolvedValue({ id: 'booking-1', status: 'CONFIRMED' });

    const result = await service.create('cust-1', { serviceId: 'svc-1', startTime: future.toISOString() });

    expect(result.id).toBe('booking-1');
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'BOOKING_CREATED' }));
  });
});
