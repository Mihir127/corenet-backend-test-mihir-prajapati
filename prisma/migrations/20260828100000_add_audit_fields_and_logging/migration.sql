-- ============================================================================
-- Adds standard audit columns (updatedAt, deletedAt) to User/Service/
-- Availability/Booking, adds createdAt to Availability (previously missing),
-- introduces the AuditLog table, and fixes booking double-booking protection.
--
-- This migration was hand-authored (not `prisma migrate dev --create-only`
-- auto-generated) because it uses PARTIAL unique indexes, which Prisma's
-- schema language cannot express declaratively. See DESIGN.md for the full
-- rationale. If you run `prisma migrate dev` again in the future to add
-- further schema changes, Prisma may propose a migration that attempts to
-- alter or drop these two partial indexes because it cannot "see" the WHERE
-- clause from schema.prisma — review any such generated migration and remove
-- that portion before applying it. Prefer `prisma migrate deploy` for
-- non-interactive/CI application of already-authored migrations.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Audit columns: User
-- ---------------------------------------------------------------------------
ALTER TABLE "User" ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "User" ADD COLUMN "deletedAt" TIMESTAMP(3);
CREATE INDEX "User_deletedAt_idx" ON "User"("deletedAt");

-- ---------------------------------------------------------------------------
-- Audit columns: Service
-- ---------------------------------------------------------------------------
ALTER TABLE "Service" ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "Service" ADD COLUMN "deletedAt" TIMESTAMP(3);
CREATE INDEX "Service_deletedAt_idx" ON "Service"("deletedAt");

-- ---------------------------------------------------------------------------
-- Audit columns: Availability (createdAt was missing entirely before this)
-- ---------------------------------------------------------------------------
ALTER TABLE "Availability" ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "Availability" ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "Availability" ADD COLUMN "deletedAt" TIMESTAMP(3);
CREATE INDEX "Availability_deletedAt_idx" ON "Availability"("deletedAt");

-- Replace the old full-table unique constraint with a PARTIAL unique index
-- that only applies to non-deleted rows, so a soft-deleted availability
-- window no longer permanently blocks re-creating the same window.
DROP INDEX IF EXISTS "Availability_serviceId_dayOfWeek_startTime_key";
CREATE UNIQUE INDEX "Availability_active_window_key"
  ON "Availability" ("serviceId", "dayOfWeek", "startTime")
  WHERE "deletedAt" IS NULL;

-- ---------------------------------------------------------------------------
-- Audit columns: Booking
-- ---------------------------------------------------------------------------
ALTER TABLE "Booking" ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "Booking" ADD COLUMN "deletedAt" TIMESTAMP(3);

-- Restore double-booking protection correctly this time: unique per
-- (serviceId, startTime) only among ACTIVE bookings (PENDING/CONFIRMED).
-- This is the fix for two separate problems at once:
--   1. The original @@unique([serviceId, startTime]) was dropped entirely in
--      a prior migration, which reopened the double-booking race condition.
--   2. That original constraint also had a latent bug: it applied to ALL
--      booking rows regardless of status, so once a booking was CANCELLED,
--      the slot could never be booked again by anyone. A partial index scoped
--      to active statuses fixes both issues together.
CREATE UNIQUE INDEX "Booking_active_slot_key"
  ON "Booking" ("serviceId", "startTime")
  WHERE "status" IN ('PENDING', 'CONFIRMED');

-- ---------------------------------------------------------------------------
-- AuditLog: durable trail of business-significant events
-- ---------------------------------------------------------------------------
CREATE TABLE "AuditLog" (
    "id"         TEXT NOT NULL,
    "action"     TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId"   TEXT NOT NULL,
    "actorId"    TEXT,
    "metadata"   JSONB,
    "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AuditLog_entityType_entityId_idx" ON "AuditLog"("entityType", "entityId");
CREATE INDEX "AuditLog_actorId_idx" ON "AuditLog"("actorId");
CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");
