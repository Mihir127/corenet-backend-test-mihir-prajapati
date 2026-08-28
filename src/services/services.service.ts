import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { BookingStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../common/audit/audit.service';
import { CreateServiceDto } from './dto/create-service.dto';
import { UpdateServiceDto } from './dto/update-service.dto';

@Injectable()
export class ServicesService {
  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
  ) {}

  async create(ownerId: string, dto: CreateServiceDto) {
    const service = await this.prisma.service.create({ data: { ...dto, ownerId } });
    await this.audit.log({ action: 'SERVICE_CREATED', entityType: 'Service', entityId: service.id, actorId: ownerId });
    return service;
  }

  findAll() {
    return this.prisma.service.findMany({ where: { isActive: true, deletedAt: null } });
  }

  async findOne(id: string) {
    const service = await this.prisma.service.findFirst({ where: { id, deletedAt: null } });
    if (!service) throw new NotFoundException('Service not found');
    return service;
  }

  async update(id: string, ownerId: string, dto: UpdateServiceDto) {
    const service = await this.findOne(id);
    if (service.ownerId !== ownerId) throw new ForbiddenException('Not the owner of this service');
    const updated = await this.prisma.service.update({ where: { id }, data: dto });
    await this.audit.log({
      action: 'SERVICE_UPDATED',
      entityType: 'Service',
      entityId: id,
      actorId: ownerId,
      metadata: dto as Record<string, unknown>,
    });
    return updated;
  }

  async remove(id: string, ownerId: string) {
    const service = await this.findOne(id);
    if (service.ownerId !== ownerId) throw new ForbiddenException('Not the owner of this service');

    const activeBookings = await this.prisma.booking.count({
      where: { serviceId: id, status: { in: [BookingStatus.CONFIRMED, BookingStatus.PENDING] } },
    });
    if (activeBookings > 0) {
      throw new ConflictException('Cannot delete a service with active bookings');
    }

    // Soft delete: preserves historical rows (past bookings still reference
    // a real Service row for reporting/audit) instead of a hard DELETE.
    await this.prisma.service.update({ where: { id }, data: { deletedAt: new Date(), isActive: false } });
    await this.audit.log({ action: 'SERVICE_DELETED', entityType: 'Service', entityId: id, actorId: ownerId });
    return { message: 'Service deleted' };
  }

  async assertOwnership(serviceId: string, ownerId: string) {
    const service = await this.findOne(serviceId);
    if (service.ownerId !== ownerId) throw new ForbiddenException('Not the owner of this service');
    return service;
  }
}
