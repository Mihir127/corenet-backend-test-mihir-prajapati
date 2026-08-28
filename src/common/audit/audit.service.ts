import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Persists a durable, queryable trail of business-significant events
 * (booking created/cancelled, service deleted, user registered, etc.) to the
 * AuditLog table. This is intentionally separate from the request-level
 * HTTP logs written by LoggingInterceptor: those are ephemeral and
 * high-volume (every request); this is a deliberate record of *meaningful*
 * state changes, written only at the call sites that matter.
 *
 * Logging must never break the request that triggered it — if the audit
 * write fails (e.g. a transient DB issue), we log the failure via the
 * standard Logger and swallow the error rather than propagating it.
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private prisma: PrismaService) {}

  async log(params: {
    action: string;
    entityType: string;
    entityId: string;
    actorId?: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    try {
      await this.prisma.auditLog.create({
        data: {
          action: params.action,
          entityType: params.entityType,
          entityId: params.entityId,
          actorId: params.actorId,
          metadata: (params.metadata as Prisma.InputJsonValue) ?? Prisma.JsonNull,
        },
      });
    } catch (err) {
      // Deliberately non-throwing: an audit-log failure is never a reason to
      // fail the user-facing request that triggered it.
      this.logger.error(`Failed to write audit log for ${params.action} on ${params.entityType}:${params.entityId}`, (err as Error).stack);
    }
  }
}
