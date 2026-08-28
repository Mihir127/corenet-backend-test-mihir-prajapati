import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../common/audit/audit.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';

@Injectable()
export class AuthService {
  constructor(
    private prisma: PrismaService,
    private jwt: JwtService,
    private audit: AuditService,
  ) {}

  async register(dto: RegisterDto) {
    // Intentionally NOT filtered by deletedAt: a soft-deleted user's email
    // remains reserved (see DESIGN.md "Soft Delete Strategy") so this must
    // reflect the true DB-level unique constraint on email.
    const existing = await this.prisma.user.findFirst({ where: { email: dto.email } });
    if (existing) throw new ConflictException('Email already registered');

    const passwordHash = await bcrypt.hash(dto.password, 10);
    const user = await this.prisma.user.create({
      data: { email: dto.email, passwordHash, name: dto.name, role: dto.role },
    });

    await this.audit.log({ action: 'USER_REGISTERED', entityType: 'User', entityId: user.id, actorId: user.id });

    return this.buildAuthResponse(user);
  }

  async login(dto: LoginDto) {
    // A soft-deleted (deactivated) account cannot authenticate.
    const user = await this.prisma.user.findFirst({ where: { email: dto.email, deletedAt: null } });
    if (!user) throw new UnauthorizedException('Invalid credentials');

    const valid = await bcrypt.compare(dto.password, user.passwordHash);
    if (!valid) throw new UnauthorizedException('Invalid credentials');

    await this.audit.log({ action: 'USER_LOGIN', entityType: 'User', entityId: user.id, actorId: user.id });

    return this.buildAuthResponse(user);
  }

  private buildAuthResponse(user: { id: string; email: string; role: string; name: string }) {
    const token = this.jwt.sign({ sub: user.id, email: user.email, role: user.role });
    return {
      accessToken: token,
      user: { id: user.id, email: user.email, name: user.name, role: user.role },
    };
  }
}
