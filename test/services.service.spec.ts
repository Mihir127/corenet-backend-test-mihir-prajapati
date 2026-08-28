import { Test } from '@nestjs/testing';
import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ServicesService } from '../src/services/services.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { AuditService } from '../src/common/audit/audit.service';

describe('ServicesService', () => {
  let service: ServicesService;
  let prisma: any;
  let audit: { log: jest.Mock };

  beforeEach(async () => {
    prisma = {
      service: { create: jest.fn(), findFirst: jest.fn(), update: jest.fn(), findMany: jest.fn() },
      booking: { count: jest.fn() },
    };
    audit = { log: jest.fn().mockResolvedValue(undefined) };

    const module = await Test.createTestingModule({
      providers: [
        ServicesService,
        { provide: PrismaService, useValue: prisma },
        { provide: AuditService, useValue: audit },
      ],
    }).compile();

    service = module.get(ServicesService);
  });

  it('throws NotFoundException when the service does not exist', async () => {
    prisma.service.findFirst.mockResolvedValue(null);
    await expect(service.findOne('missing-id')).rejects.toThrow(NotFoundException);
  });

  it('blocks an update attempt from a non-owner', async () => {
    prisma.service.findFirst.mockResolvedValue({ id: 's1', ownerId: 'owner-1' });
    await expect(service.update('s1', 'owner-2', { name: 'X' } as any)).rejects.toThrow(ForbiddenException);
  });

  it('blocks deleting a service that still has active bookings', async () => {
    prisma.service.findFirst.mockResolvedValue({ id: 's1', ownerId: 'owner-1' });
    prisma.booking.count.mockResolvedValue(2);
    await expect(service.remove('s1', 'owner-1')).rejects.toThrow(ConflictException);
  });

  it('soft-deletes (not hard-deletes) a service with no active bookings', async () => {
    prisma.service.findFirst.mockResolvedValue({ id: 's1', ownerId: 'owner-1' });
    prisma.booking.count.mockResolvedValue(0);
    prisma.service.update.mockResolvedValue({ id: 's1', deletedAt: new Date() });

    await service.remove('s1', 'owner-1');

    expect(prisma.service.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 's1' },
        data: expect.objectContaining({ isActive: false }),
      }),
    );
    expect(prisma.service.update.mock.calls[0][0].data.deletedAt).toBeInstanceOf(Date);
  });
});
