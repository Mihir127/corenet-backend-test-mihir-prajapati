# Design Overview

A NestJS backend for a service-booking platform with two roles — **Owner** (creates
and manages bookable services) and **Customer** (books available slots). The design
optimizes for correctness of the booking flow above all else, since that is the
part most likely to break under real-world concurrency.

Layering: `Controller` (HTTP + guards only) → `Service` (business rules) →
`PrismaService` (data access). DTOs validate all input at the edge. Cross-cutting
concerns — request logging and audit trail — are implemented as a global
interceptor and a globally-injectable `AuditService`, kept separate from
business logic so they can't be accidentally skipped.

# Database Schema

Every model below carries the standard audit trio: `createdAt` (set once),
`updatedAt` (Prisma-managed, bumped on every write via `@updatedAt`), and
`deletedAt` (nullable — populated only on models that support soft delete;
see "Soft Delete Strategy").

**User** — `id, email (unique), passwordHash, name, role (OWNER|CUSTOMER), createdAt, updatedAt, deletedAt`

**Service** — `id, ownerId (FK→User), name, description?, durationMinutes, price, isActive, createdAt, updatedAt, deletedAt`
Indexed on `ownerId` for "my services" lookups, and on `deletedAt` to keep
"active rows only" queries fast.

**Availability** — `id, serviceId (FK→Service, cascade delete), dayOfWeek (0-6), startTime, endTime, createdAt, updatedAt, deletedAt`
Uniqueness on `(serviceId, dayOfWeek, startTime)` is enforced by a **partial**
unique index scoped to `WHERE "deletedAt" IS NULL` (see below) rather than a
plain Prisma `@@unique`.

**Booking** — `id, serviceId (FK), customerId (FK→User), startTime, endTime, status, createdAt, updatedAt, deletedAt`
Uniqueness on `(serviceId, startTime)` is enforced by a **partial** unique
index scoped to `WHERE "status" IN ('PENDING','CONFIRMED')` — see "Critical
Bug Fix" below. `deletedAt` exists for schema consistency and possible future
admin purge tooling, but current business logic never sets it: a booking's
lifecycle is fully governed by `status`, not soft delete.

**AuditLog** *(new)* — `id, action, entityType, entityId, actorId?, metadata (JSON)?, createdAt`
An append-only, immutable record of business-significant events. No
`updatedAt`/`deletedAt` — log entries are never modified or removed.

# Database Relationships

- `User (1) —— (N) Service` (as owner)
- `User (1) —— (N) Booking` (as customer)
- `Service (1) —— (N) Availability`
- `Service (1) —— (N) Booking`
- `AuditLog` references entities loosely by `(entityType, entityId)` string
  pair rather than a Prisma relation, since it needs to point at rows across
  multiple unrelated models (User, Service, Availability, Booking) uniformly.

# API Surface

See `README.md` for the full endpoint table — unchanged by this update; every
existing route keeps the same request/response shape.

# Authentication & Authorization

JWT (HS256) issued at register/login, containing `sub`, `email`, `role`. The
`JwtStrategy` re-fetches the user from the DB on every request, now filtered
by `deletedAt: null`, so a still-valid token for a deactivated account is
rejected immediately rather than only at the next login. `RolesGuard` reads a
`@Roles()` metadata array set on each handler and checks it against
`request.user.role`. Resource-level ownership is checked inside the service
layer, since it requires a DB lookup specific to the route's `:id` param.

# Booking Flow

1. Owner creates a `Service`, then adds one or more `Availability` windows.
2. Customer calls `GET /services/:id/slots?date=YYYY-MM-DD`. Candidate slots
   are computed by walking each matching-day, non-deleted `Availability`
   window in `durationMinutes` increments, then removing any slot with an
   existing `PENDING`/`CONFIRMED` booking and any slot in the past.
3. Customer calls `POST /bookings`. The service re-validates, then attempts
   an `INSERT`.
4. **Concurrency guarantee**: a partial unique index on
   `(serviceId, startTime) WHERE status IN ('PENDING','CONFIRMED')` makes the
   database itself the arbiter when two requests race for the same slot —
   only one `INSERT` can succeed; the loser gets a Prisma `P2002` error,
   translated to `409 Conflict`. See "Critical Bug Fix" for why this is
   scoped to active statuses rather than a plain unique constraint.
5. Owner can transition a booking through a restricted state machine.
   Customer can cancel their own booking if still `PENDING`/`CONFIRMED`.
6. Every create/cancel/status-change writes an `AuditLog` entry (best-effort,
   never blocks the request — see "Logging Architecture").

# Business Rules

Unchanged from the original design — see the table in "Edge Cases" below.
Valid status transitions:
- `PENDING → CONFIRMED | CANCELLED`
- `CONFIRMED → COMPLETED | NO_SHOW | CANCELLED`
- `COMPLETED`, `CANCELLED`, `NO_SHOW` are terminal.

# Edge Cases

| Case | Result |
|---|---|
| Double booking / concurrent race for same slot | `409` via partial unique index |
| Rebooking a slot after its prior booking was cancelled | Allowed — the partial index only covers active statuses |
| Booking outside availability window | `400` |
| Booking a past date/time | `400` |
| Invalid/non-existent (or soft-deleted) service ID | `404` |
| Owner edits another owner's service | `403` |
| Customer cancels another customer's booking | `403` |
| Cancelling a `COMPLETED`/`NO_SHOW` booking | `400` (invalid transition) |
| Deleting a service with active bookings | `409` (service is soft-deleted only once bookings are resolved) |
| Duplicate email at registration | `409` (checked against ALL users, deleted or not — see Soft Delete Strategy) |
| Login to a deactivated (soft-deleted) account | `401` |
| Malformed request body | `400` (class-validator) |
| Missing/invalid JWT | `401` |
| Wrong role for a route | `403` |

# Error Handling

The global `HttpExceptionFilter` normalizes every thrown exception to a
consistent JSON shape and now also **logs** every error through the
application logger: 4xx responses are logged at `warn` (expected client
outcomes, useful for monitoring, not incidents); 5xx responses are logged at
`error` with the full stack trace. Unhandled non-HTTP exceptions are always
logged as `error` and returned to the client as a generic `500` with no
internal details leaked.

# Soft Delete Strategy

Soft delete (`deletedAt` timestamp instead of a hard `DELETE`) is applied to
**User**, **Service**, and **Availability** — the three models with an actual
delete/deactivate code path. It is deliberately **not** wired into query
filtering for **Booking**, whose lifecycle is already fully expressed by
`status`; adding a second, overlapping "is this row gone" concept there would
just create ambiguity (is a `CANCELLED` booking "deleted"? is a soft-deleted
one still `CONFIRMED`?). The `deletedAt` column still exists on `Booking` for
schema consistency and potential future admin purge tooling — it's just never
set by current business logic.

**Why soft delete at all**: preserves historical/audit data (a completed
booking should still be able to show the exact service it was for), avoids
orphaning foreign keys, and supports "undo"/recovery use cases. Hard deletes
were replaced with `update({ data: { deletedAt: new Date() } })`, and all
read queries (`findOne`, `findAll`, `findByService`) now filter `deletedAt: null`.

**The uniqueness-collision problem, and why partial indexes solve it**:
naively adding `deletedAt` to a model with an existing `@@unique` breaks one
of two things. If the unique constraint ignores `deletedAt`, a soft-deleted
row permanently blocks recreating the same value (e.g. an owner could never
re-add a Monday 9am-5pm window after deleting and wanting to re-add it
identically). If you try to fix that by adding `deletedAt` into the composite
unique key, it silently doesn't work either — Postgres treats `NULL` values as
*distinct* from each other in unique constraints, so
`@@unique([serviceId, dayOfWeek, startTime, deletedAt])` would allow multiple
*live* (non-deleted, `deletedAt = NULL`) rows with the same window, which
defeats the constraint's entire purpose.

The correct fix is a **partial unique index** — `WHERE "deletedAt" IS NULL` —
which Postgres supports natively but Prisma's schema language cannot express
declaratively (as of Prisma 5, no `@@unique(..., where: ...)` syntax exists).
So for `Availability`, the `@@unique` was removed from `schema.prisma` and
replaced with hand-written raw SQL in the migration:
`CREATE UNIQUE INDEX ... WHERE "deletedAt" IS NULL`. `User.email` is handled
differently: it stays a plain, unscoped unique constraint, meaning a
deactivated user's email remains permanently reserved and cannot be reused by
a new registration. This is an intentional business decision (prevents
account-recycling abuse and keeps historical FK references unambiguous), not
an oversight — documented here so it isn't "fixed" by accident later.

**Caveat for future schema changes**: because `prisma migrate dev` diffs
`schema.prisma` against the database to decide what's missing, and it cannot
see the `WHERE` clause behind a partial index, it may in the future propose a
migration that tries to alter or drop these partial indexes when you next run
it to add unrelated changes. Review any auto-generated migration for that
before applying, or use `prisma migrate deploy` (which just applies
already-written migration files in order, without diffing/prompting) for
non-interactive environments.

# Critical Bug Fix: Double-Booking Protection

During this update, code review surfaced that a previous change had
**removed** the database-level unique constraint that prevented
double-booking entirely (a migration named
`remove_unique_booking_constraint`), leaving the system vulnerable to the
exact race condition it was built to prevent — two customers could both
successfully book the same slot if their requests overlapped.

The likely reason it was removed: the *original* constraint,
`@@unique([serviceId, startTime])`, applied to **every** booking row
regardless of status. That meant once a booking was `CANCELLED`, the
`(serviceId, startTime)` pair stayed permanently occupied at the database
level — nobody could ever book that exact slot again, even though
`getAvailableSlots()` correctly considered it free again. That's a real bug,
and removing the constraint "fixed" the symptom while reintroducing the much
more serious problem it existed to solve.

**The fix implemented here**: a partial unique index scoped to only active
statuses — `CREATE UNIQUE INDEX ... ON "Booking" ("serviceId", "startTime") WHERE "status" IN ('PENDING', 'CONFIRMED')`.
This restores full double-booking protection under concurrency *and* allows a
slot to be rebooked after cancellation, solving both problems with a single
index instead of trading one bug for the other.

# Logging Architecture

Two distinct, deliberately separate logging mechanisms, matching the two
different things "logging" needs to cover in this system:

**1. Application / Request logs (ephemeral, high-volume)** — every inbound
HTTP request is logged once it completes via a global `LoggingInterceptor`
(method, path, status code, duration, authenticated user). All framework and
application `Logger` calls (including Nest's own internal logs) are routed
through **Winston**, configured in `src/common/logger/winston.config.ts`:
- Console: colorized/pretty in development, structured JSON in production
  (`NODE_ENV=production`) so it's ready to ship to a log aggregator.
- `logs/combined.log`: every info-level-and-above entry.
- `logs/error.log`: error-level entries only, for fast incident triage.

This intentionally does **not** touch the database — logging every request to
a table would add a write to the hot path of every single API call.

**2. Error logs** — the global `HttpExceptionFilter` logs every thrown
exception (see "Error Handling" above) through the same Winston-backed
logger, so error logs land in `logs/error.log` alongside any other
error-level output, with full stack traces for 5xx failures.

**3. Audit trail (durable, low-volume, queryable)** — `AuditService`
(`src/common/audit/audit.service.ts`) persists a row to the `AuditLog` table
for business-significant state changes only: user register/login, service
create/update/delete, availability create/delete, booking
create/cancel/status-change. This is a deliberately different mechanism from
request logs — it's meant to answer "who cancelled booking X and when",
queryable via normal SQL/Prisma, not "how many requests did we serve today".
It's globally injectable (`LoggerModule` is `@Global()`) and every write is
wrapped in a try/catch: **a failure to write an audit entry never fails the
user-facing request that triggered it** — it's logged as an error via the
regular application logger instead. This resilience is covered by a dedicated
unit test (`test/audit.service.spec.ts`).

# Assumptions

- Slot granularity equals the service's own `durationMinutes`.
- Availability is a recurring weekly pattern; no date-specific overrides.
- All times are handled in UTC.
- A newly created booking is immediately `CONFIRMED` (no owner-approval step).
- Request-level logs are file-based (Winston) rather than shipped to an
  external aggregator — appropriate for local/interview-scale deployment;
  swapping in a Datadog/CloudWatch transport is a config-only change since
  Winston's JSON output in production mode is already aggregator-ready.

# Design Decisions

- **Partial unique indexes over application-level locking**: enforced by
  Postgres itself, works correctly across multiple app instances, and needs
  no distributed lock.
- **Soft delete implemented explicitly per-service, not via a global Prisma
  middleware**: a `$use` middleware that auto-rewrites every `delete`/
  `findMany`/`findUnique` call is tempting, but it silently does *not* apply
  to nested relation reads (`include: { bookings: true }`), which would leak
  soft-deleted rows through relations without anyone noticing. Explicit
  `deletedAt: null` filters at each call site are more code, but are
  transparent, correct, and easy to review.
- **AuditLog as a separate table from request logs**: different write
  frequency, different retention needs, different consumers (an audit trail
  is read by humans investigating a specific booking; request logs are read
  by monitoring tooling).

# Trade-offs

- Slot computation is done in application code rather than a SQL-generated
  calendar table — simpler to read and test, at some cost to efficiency for
  very large availability sets (acceptable at this scale).
- Hand-authored migration for the partial indexes trades a small amount of
  future `prisma migrate dev` friction (see caveat above) for correctness
  that Prisma's schema language can't otherwise express.
- File-based logs (not yet shipped anywhere) require manual log rotation in
  a real production deployment; acceptable for this scope, flagged as a
  Future Improvement.

# Future Improvements

- Date-specific availability overrides / holidays / blackout dates
- Pagination on list endpoints
- Refresh tokens / token revocation
- Rate limiting on `/auth/login`
- Log rotation (e.g. `winston-daily-rotate-file`) and shipping logs to an
  external aggregator in production
- An admin-facing endpoint to query `AuditLog` (currently DB-only access)
- Idempotency keys on `POST /bookings` for extra client-side safety
