import { Test } from '@nestjs/testing';
import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { Role } from '@prisma/client';
import { AuthService } from '../src/auth/auth.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { AuditService } from '../src/common/audit/audit.service';

describe('AuthService', () => {
  let service: AuthService;
  let prisma: { user: { findFirst: jest.Mock; create: jest.Mock } };
  let jwt: { sign: jest.Mock };
  let audit: { log: jest.Mock };

  beforeEach(async () => {
    prisma = { user: { findFirst: jest.fn(), create: jest.fn() } };
    jwt = { sign: jest.fn().mockReturnValue('signed-token') };
    audit = { log: jest.fn().mockResolvedValue(undefined) };

    const module = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: prisma },
        { provide: JwtService, useValue: jwt },
        { provide: AuditService, useValue: audit },
      ],
    }).compile();

    service = module.get(AuthService);
  });

  it('registers a new user and returns a token', async () => {
    prisma.user.findFirst.mockResolvedValue(null);
    prisma.user.create.mockResolvedValue({
      id: '1',
      email: 'a@a.com',
      name: 'A',
      role: Role.CUSTOMER,
      passwordHash: 'hash',
    });

    const result = await service.register({
      email: 'a@a.com',
      password: 'password1',
      name: 'A',
      role: Role.CUSTOMER,
    });

    expect(result.accessToken).toBe('signed-token');
    expect(result.user.email).toBe('a@a.com');
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'USER_REGISTERED' }));
  });

  it('rejects registration with a duplicate email', async () => {
    prisma.user.findFirst.mockResolvedValue({ id: '1', email: 'a@a.com' });

    await expect(
      service.register({ email: 'a@a.com', password: 'password1', name: 'A', role: Role.CUSTOMER }),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects login with a wrong password', async () => {
    const passwordHash = await bcrypt.hash('correct-password', 10);
    prisma.user.findFirst.mockResolvedValue({
      id: '1',
      email: 'a@a.com',
      name: 'A',
      role: Role.CUSTOMER,
      passwordHash,
      deletedAt: null,
    });

    await expect(service.login({ email: 'a@a.com', password: 'wrong-password' })).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('rejects login for a soft-deleted (deactivated) account', async () => {
    // findFirst is called with deletedAt: null, so a deactivated account
    // simply won't be found by the query — simulate that here.
    prisma.user.findFirst.mockResolvedValue(null);

    await expect(service.login({ email: 'deactivated@a.com', password: 'whatever' })).rejects.toThrow(
      UnauthorizedException,
    );
  });
});
