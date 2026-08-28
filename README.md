# Service Booking API

A backend service for a service-booking platform. Business **Owners** create bookable
**Services** with weekly **Availability** windows; **Customers** browse open slots and
create **Bookings**. Double-booking is prevented even under concurrent requests via a
database-level partial unique index, and every state-changing action is recorded in a
durable audit trail.

## Features

- JWT authentication (register/login) with bcrypt-hashed passwords
- Two roles: `OWNER` and `CUSTOMER`, enforced with route guards
- Owners: create/update/delete services, define availability, manage bookings
  (confirm status transitions: `COMPLETED` / `NO_SHOW`)
- Customers: browse services, view free slots, create/cancel bookings
- Race-safe double-booking prevention via a Postgres partial unique index
- Full audit trail (`createdAt` / `updatedAt` / `deletedAt`) with soft delete on
  User, Service, and Availability — hard deletes never happen for these
- Structured application/error logging (Winston: console + `logs/*.log`) plus
  a durable, queryable `AuditLog` table for business-significant events
- Global validation (`class-validator`, whitelist mode) and a global exception filter
  returning a consistent JSON error shape
- Unit tests (Jest) for the critical auth/service/booking/audit logic, fully mocked — no DB required

## Technology Stack

NestJS · TypeScript (strict) · Prisma ORM · PostgreSQL · JWT (Passport) · class-validator

## Prerequisites

- Node.js 18+
- PostgreSQL running locally (or reachable via `DATABASE_URL`)
- npm

## Installation

```bash
npm install
```

## PostgreSQL Setup

Create a database (adjust name/credentials as you like):

```bash
createdb booking_db
# or, from the psql shell:
# CREATE DATABASE booking_db;
```

## Environment Configuration

Copy the example file and edit it:

```bash
cp .env.example .env
```

```env
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/booking_db?schema=public"
JWT_SECRET="replace-with-a-long-random-secret"
JWT_EXPIRES_IN="1d"
PORT=3000
```

## Database Setup (Prisma)

```bash
npx prisma generate
npx prisma migrate dev
```

This applies all three migrations in order, creating `User`, `Service`,
`Availability`, `Booking`, and `AuditLog`, along with the partial unique
indexes that back double-booking prevention and availability-window
uniqueness (see `DESIGN.md` → "Soft Delete Strategy" for why these are
partial indexes rather than plain `@@unique` constraints, and a caveat about
running `prisma migrate dev` again in the future).

If you're setting this up fresh (never ran migrations against this DB
before), `npx prisma migrate dev` alone applies all three migrations and
regenerates the client — no extra flags needed.

Optional — inspect data visually:

```bash
npx prisma studio
```

## Logs

Application/request and error logs are written to:

- `logs/combined.log` — every request and application log entry
- `logs/error.log` — errors only (with stack traces for 5xx failures)

Console output mirrors the same logs (pretty-printed in development, JSON in
production — set `NODE_ENV=production`). Both files are gitignored; the
`logs/` folder itself is created automatically on first run.

The durable, queryable audit trail (who booked/cancelled/deleted what, and
when) lives in the `AuditLog` table — query it directly via `npx prisma studio`
or any SQL client.

## Running the Application

```bash
npm run start:dev
```

The API listens on `http://localhost:3000` by default.

## Running Tests

```bash
npm run test
```

Tests mock Prisma entirely — no database connection is required.

## Project Structure

```
src/
├── auth/                 # register, login, JWT strategy
├── services/              # owner-managed bookable services
├── availability/           # weekly availability windows per service
├── bookings/                # slot computation + booking lifecycle (core logic)
├── prisma/                   # PrismaService (global module)
├── common/
│   ├── decorators/            # @Roles, @CurrentUser
│   ├── guards/                 # JwtAuthGuard, RolesGuard
│   ├── filters/                 # global HttpExceptionFilter (logs every error)
│   ├── interceptors/             # global LoggingInterceptor (request logs)
│   ├── audit/                     # AuditService — durable business-event trail
│   └── logger/                     # Winston config + global LoggerModule
├── app.module.ts
└── main.ts
prisma/schema.prisma
prisma/migrations/
test/*.spec.ts
logs/                    # generated on first run — combined.log, error.log
```

## Authentication

1. `POST /auth/register` with `{ email, password, name, role }` (`role` is `OWNER` or `CUSTOMER`)
2. `POST /auth/login` with `{ email, password }` → returns `{ accessToken, user }`
3. Send `Authorization: Bearer <accessToken>` on protected routes

## API Overview

| Method | Route | Auth | Role |
|---|---|---|---|
| POST | `/auth/register` | – | – |
| POST | `/auth/login` | – | – |
| POST | `/services` | JWT | OWNER |
| GET | `/services` | – | – |
| GET | `/services/:id` | – | – |
| PATCH | `/services/:id` | JWT | OWNER (must own) |
| DELETE | `/services/:id` | JWT | OWNER (must own) |
| POST | `/services/:id/availability` | JWT | OWNER (must own) |
| GET | `/services/:id/availability` | – | – |
| DELETE | `/availability/:id` | JWT | OWNER (must own) |
| GET | `/services/:id/slots?date=YYYY-MM-DD` | – | – |
| POST | `/bookings` | JWT | CUSTOMER |
| GET | `/bookings/me` | JWT | CUSTOMER |
| GET | `/bookings/owner` | JWT | OWNER |
| PATCH | `/bookings/:id/cancel` | JWT | CUSTOMER (must own) |
| PATCH | `/bookings/:id/status` | JWT | OWNER (must own service) |

See `DESIGN.md` for full request/response shapes, business rules, and edge cases.

## Example Usage

```bash
# Register an owner
curl -X POST http://localhost:3000/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"owner@test.com","password":"password1","name":"Owner","role":"OWNER"}'

# Login and grab the token
TOKEN=$(curl -s -X POST http://localhost:3000/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"owner@test.com","password":"password1"}' | jq -r .accessToken)

# Create a service
curl -X POST http://localhost:3000/services \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Haircut","durationMinutes":30,"price":25}'
```

## Key Design Decisions

- **Double-booking prevention** relies on a database partial unique index on
  `(serviceId, startTime) WHERE status IN ('PENDING','CONFIRMED')`, not just
  an application-level check — this is what makes it safe under concurrent
  requests, and also what allows a slot to be rebooked after cancellation.
  See `DESIGN.md` → "Critical Bug Fix" for the full story.
- **Soft delete** (`deletedAt`) on User/Service/Availability instead of hard
  `DELETE`, with `deletedAt: null` filters applied explicitly at each read
  call site (not a global Prisma middleware — see `DESIGN.md` → "Design
  Decisions" for why).
- **Two separate logging mechanisms**: ephemeral Winston-backed request/error
  logs (`logs/*.log`) for monitoring, and a durable `AuditLog` table for
  business-significant events. See `DESIGN.md` → "Logging Architecture".
- Controllers are thin; all business rules (ownership, transitions, availability
  checks) live in services.
- Prisma's generated `Role`/`BookingStatus` enums are used directly as the single
  source of truth instead of duplicating them elsewhere.
