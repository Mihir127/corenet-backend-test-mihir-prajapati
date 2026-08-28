import { Test } from '@nestjs/testing';
import { AuditService } from '../src/common/audit/audit.service';
import { PrismaService } from '../src/prisma/prisma.service';

describe('AuditService', () => {
  let service: AuditService;
  let prisma: { auditLog: { create: jest.Mock } };

  beforeEach(async () => {
    prisma = { auditLog: { create: jest.fn() } };

    const module = await Test.createTestingModule({
      providers: [AuditService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    service = module.get(AuditService);
  });

  it('persists an audit entry with the given fields', async () => {
    prisma.auditLog.create.mockResolvedValue({ id: 'log-1' });

    await service.log({
      action: 'BOOKING_CREATED',
      entityType: 'Booking',
      entityId: 'b1',
      actorId: 'user-1',
      metadata: { serviceId: 'svc-1' },
    });

    expect(prisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'BOOKING_CREATED',
          entityType: 'Booking',
          entityId: 'b1',
          actorId: 'user-1',
        }),
      }),
    );
  });

  it('never throws when the underlying write fails — a logging failure must not break the caller', async () => {
    prisma.auditLog.create.mockRejectedValue(new Error('DB unavailable'));

    await expect(
      service.log({ action: 'BOOKING_CREATED', entityType: 'Booking', entityId: 'b1' }),
    ).resolves.toBeUndefined();
  });
});
