import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PrismaService } from '../../prisma/prisma.service';
import { ConfigService } from '@nestjs/config';
import { jwtSecret } from '../jwt-secret';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private prisma: PrismaService,
    configService: ConfigService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: jwtSecret(configService),
    });
  }

  async validate(payload: { sub: string; email: string }) {
    await this.prisma.user.updateMany({
      where: { id: payload.sub, plan: { not: 'FREE' }, planExpiresAt: { lte: new Date() } },
      data: { plan: 'FREE', planExpiresAt: null },
    });
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: { id: true, email: true, isEmailVerified: true },
    });

    if (!user || !user.isEmailVerified) {
      throw new UnauthorizedException('Пользователь не найден');
    }

    // Этот объект автоматически прокинется в request.user
    return { id: user.id, email: user.email };
  }
}
