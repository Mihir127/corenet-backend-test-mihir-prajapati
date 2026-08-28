import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../common/audit/audit.service';
import { ServicesService } from '../services/services.service';
import { CreateAvailabilityDto } from './dto/create-availability.dto';

@Injectable()
export class AvailabilityService {
  constructor(
    private prisma: PrismaService,
    private servicesService: ServicesService,
    private audit: AuditService,
  ) {}

  async create(serviceId: string, ownerId: string, dto: CreateAvailabilityDto) {
    await this.servicesService.assertOwnership(serviceId, ownerId);

    if (dto.startTime >= dto.endTime) {
      throw new BadRequestException('endTime must be after startTime');
    }

    try {
      const availability = await this.prisma.availability.create({ data: { serviceId, ...dto } });
      await this.audit.log({
        action: 'AVAILABILITY_CREATED',
        entityType: 'Availability',
        entityId: availability.id,
        actorId: ownerId,
        metadata: { serviceId, ...dto },
      });
      return availability;
    } catch (e) {
      // Raised by the partial unique index on (serviceId, dayOfWeek,
      // startTime) WHERE deletedAt IS NULL — see migration for details.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException('This availability window already exists');
      }
      throw e;
    }
  }

  findByService(serviceId: string) {
    return this.prisma.availability.findMany({
      where: { serviceId, deletedAt: null },
      orderBy: { dayOfWeek: 'asc' },
    });
  }

  async remove(id: string, ownerId: string) {
    const availability = await this.prisma.availability.findFirst({ where: { id, deletedAt: null } });
    if (!availability) throw new NotFoundException('Availability not found');

    await this.servicesService.assertOwnership(availability.serviceId, ownerId);

    // Soft delete: keeps historical scheduling data intact and, thanks to
    // the partial unique index, immediately frees up the (serviceId,
    // dayOfWeek, startTime) combination for a fresh window to be created.
    await this.prisma.availability.update({ where: { id }, data: { deletedAt: new Date() } });
    await this.audit.log({
      action: 'AVAILABILITY_DELETED',
      entityType: 'Availability',
      entityId: id,
      actorId: ownerId,
    });
    return { message: 'Availability removed' };
  }
}
