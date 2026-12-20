import { Optional } from '@nestjs/common';
import { EventsService } from '../events/events.service';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
  ServiceUnavailableException,
  Logger,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import { ConfigService } from '@nestjs/config';
import { MailService } from '../mail/mail.service';
import * as bcrypt from 'bcrypt';
import { randomInt, randomUUID } from 'crypto';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Prisma, type User } from '@prisma/client';
import {
  RegisterDto,
  LoginDto,
  VerifyCodeDto,
  ResendCodeDto,
  ClearPendingProjectDto,
} from './dto/auth.dto';
import {
  normalizeBehanceProjectUrl,
  PENDING_PROJECT_TTL_MS,
  isPendingProjectDraftId,
} from './pending-project';

const CLEARED_PENDING_PROJECT = {
  pendingProjectUrl: null,
  pendingProjectDraftId: null,
  pendingProjectExpiresAt: null,
} as const;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private configService: ConfigService,
    private mailService: MailService,
    @Optional() private events?: EventsService,
  ) {}

  checkIsAdmin(email: string): boolean {
    const defaultAdmins = ['dom.craft.digital@gmail.com'];
    const envAdminsRaw = this.configService.get<string>('ADMIN_EMAILS') || '';
    const envAdmins = envAdminsRaw
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter((e) => e.length > 0);

    const allowedAdmins = new Set([...defaultAdmins, ...envAdmins]);
    return allowedAdmins.has((email || '').trim().toLowerCase());
  }

  private generateOtpCode(): string {
    return randomInt(100000, 1000000).toString();
  }

  private async sendCode(email: string, code: string, name?: string | null) {
    if (!await this.mailService.sendVerificationCode(email, code, name || undefined)) {
      // Clear only this failed code, never a newer concurrent request.
      await this.prisma.user.updateMany({ where: { email, isEmailVerified: false, verificationCode: code }, data: { verificationCode: null, verificationCodeExpires: null } });
      throw new ServiceUnavailableException('Не удалось отправить код. Попробуйте ещё раз.');
    }
  }

  async register(dto: RegisterDto) {
    // Validate before any account writes or mail, including direct service use.
    const pendingUrl = this.registrationPendingProjectUrl(dto);
    const candidate = await this.prisma.user.findUnique({
      where: { email: dto.email.toLowerCase().trim() },
    });

    const code = this.generateOtpCode();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 минут

    if (candidate) {
      if (candidate.isEmailVerified) {
        throw new ConflictException('Пользователь с таким email уже зарегистрирован');
      }

      // An email alone must never replace a pending signup's password. Otherwise
      // the recipient could verify the new code while retaining an attacker's password.
      if (!await bcrypt.compare(dto.password, candidate.passwordHash)) {
        throw new ConflictException(
          'Регистрация на этот email уже начата. Используйте исходный пароль или войдите в аккаунт.',
        );
      }

      const updated = await this.prisma.user
        .updateMany({
          where: {
            id: candidate.id,
            isEmailVerified: false,
            passwordHash: candidate.passwordHash,
          },
          data: {
            name: dto.name || candidate.name,
            verificationCode: code,
            verificationCodeExpires: expiresAt,
            ...(pendingUrl ? this.pendingProjectData(pendingUrl) : {}),
          },
        })
        .catch((error: unknown) => {
          // Prisma diagnostics can contain write arguments. Keep private draft
          // URLs out of Nest's unhandled-error logger.
          if (pendingUrl) {
            throw new ServiceUnavailableException(
              'Не удалось сохранить регистрацию. Попробуйте ещё раз.',
            );
          }
          throw error;
        });
      if (updated.count !== 1) throw new ConflictException('Почта уже подтверждена. Войдите с паролем.');

      await this.sendCode(candidate.email, code, candidate.name);

      return {
        requiresVerification: true,
        email: candidate.email,
        message: 'Код подтверждения отправлен на вашу почту',
      };
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(dto.password, salt);
    let user: User;
    try {
      user = await this.prisma.user.create({
        data: {
          email: dto.email.toLowerCase().trim(),
          passwordHash,
          name: dto.name,
          isEmailVerified: false,
          verificationCode: code,
          verificationCodeExpires: expiresAt,
          ...(pendingUrl ? this.pendingProjectData(pendingUrl) : {}),
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        // A competing signup won the unique email insert. Do not retry by
        // overwriting its credentials or send a code for the losing request.
        throw new ConflictException(
          'Регистрация на этот email уже начата. Используйте исходный пароль или войдите в аккаунт.',
        );
      }
      if (pendingUrl) {
        throw new ServiceUnavailableException(
          'Не удалось сохранить регистрацию. Попробуйте ещё раз.',
        );
      }
      throw error;
    }

    // Keep private signup intent out of telemetry, including its call arguments.
    await this.events?.registered(
      { id: user.id, email: user.email, createdAt: user.createdAt },
      {
        visitorId: dto.visitorId,
        ...(dto.entryId ? {entryId: dto.entryId} : {}),
        acquisitionSource: dto.acquisitionSource,
        acquisitionLandingPath: dto.acquisitionLandingPath,
        analyticsInternal: dto.analyticsInternal,
      },
    );
    await this.sendCode(user.email, code, user.name);

    return {
      requiresVerification: true,
      email: user.email,
      message: 'Код подтверждения отправлен на вашу почту',
    };
  }

  async verifyEmailCode(dto: VerifyCodeDto) {
    const email = dto.email.toLowerCase().trim();
    const code = dto.code.trim();

    const user = await this.prisma.user.findUnique({
      where: { email },
    });

    if (!user) {
      throw new NotFoundException('Пользователь не найден');
    }

    if (user.isEmailVerified) {
      throw new BadRequestException('Почта уже подтверждена. Войдите с паролем.');
    }

    if (!user.verificationCode || user.verificationCode !== code) {
      throw new BadRequestException('Неверный код подтверждения');
    }

    if (!user.verificationCodeExpires || user.verificationCodeExpires < new Date()) {
      throw new BadRequestException('Срок действия кода истек. Запросите новый код.');
    }

    // Успешная верификация
    const consumed = await this.prisma.user.updateMany({
      where: {
        id: user.id,
        isEmailVerified: false,
        verificationCode: code,
        verificationCodeExpires: { gt: new Date() },
      },
      data: {
        isEmailVerified: true,
        verificationCode: null,
        verificationCodeExpires: null,
      },
    });

    if (consumed.count !== 1) {
      throw new BadRequestException('Код уже использован или срок его действия истёк.');
    }
    await this.events?.record('EMAIL_VERIFIED', user.id, user.id);
    return this.generateToken(user.id, user.email);
  }

  async resendVerificationCode(dto: ResendCodeDto) {
    const email = dto.email.toLowerCase().trim();

    const user = await this.prisma.user.findUnique({
      where: { email },
    });

    if (!user) {
      throw new NotFoundException('Пользователь не найден');
    }

    if (user.isEmailVerified) {
      throw new BadRequestException('Почта уже подтверждена. Вы можете войти в аккаунт.');
    }

    // Защита от частого спама: если код отправлен менее 60 секунд назад
    if (user.verificationCodeExpires) {
      const msRemaining = user.verificationCodeExpires.getTime() - Date.now();
      // 15 минут = 900 000 мс. Если осталось больше 14 минут (840 000 мс), прошло менее 60 сек
      if (msRemaining > 14 * 60 * 1000) {
        throw new BadRequestException('Пожалуйста, подождите 1 минуту перед повторным запросом кода.');
      }
    }

    const code = this.generateOtpCode();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 минут

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        verificationCode: code,
        verificationCodeExpires: expiresAt,
      },
    });

    await this.sendCode(user.email, code, user.name);

    return {
      success: true,
      message: 'Новый проверочный код отправлен на вашу почту',
    };
  }

  async login(dto: LoginDto) {
    const email = dto.email.toLowerCase().trim();
    const user = await this.prisma.user.findUnique({
      where: { email },
    });

    if (!user) {
      throw new UnauthorizedException('Неверный email или пароль');
    }

    const isPasswordValid = await bcrypt.compare(
      dto.password,
      user.passwordHash,
    );
    if (!isPasswordValid) {
      throw new UnauthorizedException('Неверный email или пароль');
    }

    // Проверка верификации почты
    if (!user.isEmailVerified) {
      // Reuse a recently accepted code; repeated login must not invalidate it.
      if (user.verificationCode && user.verificationCodeExpires && user.verificationCodeExpires.getTime() > Date.now() + 14 * 60000) {
        throw new ForbiddenException({ statusCode: 403, error: 'REQUIRES_VERIFICATION', requiresVerification: true, email: user.email, message: 'Введите код из недавно отправленного письма.' });
      }
      const code = this.generateOtpCode();
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

      await this.prisma.user.update({
        where: { id: user.id },
        data: {
          verificationCode: code,
          verificationCodeExpires: expiresAt,
        },
      });

      await this.sendCode(user.email, code, user.name);

      throw new ForbiddenException({
        statusCode: 403,
        error: 'REQUIRES_VERIFICATION',
        requiresVerification: true,
        email: user.email,
        message: 'Пожалуйста, подтвердите вашу почту. Проверочный код отправлен на ваш email.',
      });
    }

    return this.generateToken(user.id, user.email);
  }

  async getProfile(userId: string) {
    if (!userId) {
      throw new UnauthorizedException('Пользователь не найден');
    }
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        plan: true,
        tagBalance: true,
        planExpiresAt: true,
        createdAt: true,
        isEmailVerified: true,
        pendingProjectUrl: true,
        pendingProjectDraftId: true,
        pendingProjectExpiresAt: true,
      },
    });

    if (!user) {
      throw new UnauthorizedException('Пользователь не найден');
    }

    const {
      pendingProjectUrl,
      pendingProjectDraftId,
      pendingProjectExpiresAt,
      ...profile
    } = user;
    const now = new Date();
    if (
      user.isEmailVerified &&
      pendingProjectExpiresAt &&
      pendingProjectExpiresAt <= now
    ) {
      // Generation CAS: a stale GET must never clear a newer accepted save.
      try {
        await this.prisma.user.updateMany({
          where: {
            id: user.id,
            pendingProjectDraftId,
            pendingProjectExpiresAt: { lte: now },
          },
          data: CLEARED_PENDING_PROJECT,
        });
      } catch {
        // Logical expiry still applies if physical cleanup is unavailable.
        this.logger.error('Could not expire pending project draft');
      }
    }
    const normalizedUrl = normalizeBehanceProjectUrl(pendingProjectUrl);
    const pendingProject =
      user.isEmailVerified &&
      normalizedUrl &&
      isPendingProjectDraftId(pendingProjectDraftId) &&
      pendingProjectExpiresAt &&
      pendingProjectExpiresAt > now
        ? {
            url: normalizedUrl,
            draftId: pendingProjectDraftId,
            expiresAt: pendingProjectExpiresAt.toISOString(),
          }
        : null;

    return {
      ...profile,
      isAdmin: this.checkIsAdmin(user.email),
      pendingProject,
    };
  }

  async clearPendingProject(userId: string, dto: ClearPendingProjectDto) {
    if (!userId) {
      throw new UnauthorizedException('Пользователь не найден');
    }
    if (!isPendingProjectDraftId(dto?.draftId)) {
      throw new BadRequestException('Некорректный черновик проекта');
    }
    const cleared = await this.prisma.user.updateMany({
      where: {
        id: userId,
        isEmailVerified: true,
        pendingProjectDraftId: dto.draftId,
      },
      data: CLEARED_PENDING_PROJECT,
    });
    return { cleared: cleared.count === 1 };
  }

  @Cron(CronExpression.EVERY_HOUR, { name: 'expire-pending-projects' })
  async clearExpiredPendingProjects() {
    try {
      await this.prisma.user.updateMany({
        where: { pendingProjectExpiresAt: { lte: new Date() } },
        data: CLEARED_PENDING_PROJECT,
      });
    } catch {
      // Do not log Prisma errors: they can include private query values.
      this.logger.error('Could not expire pending project drafts');
    }
  }

  private registrationPendingProjectUrl(dto: RegisterDto): string | null {
    if (dto.pendingProject === undefined) return null;
    if (
      !dto.pendingProject ||
      typeof dto.pendingProject !== 'object' ||
      Array.isArray(dto.pendingProject)
    ) {
      throw new BadRequestException('Укажите ссылку на проект Behance');
    }
    const url = normalizeBehanceProjectUrl(dto.pendingProject.url);
    if (!url) throw new BadRequestException('Укажите ссылку на проект Behance');
    return url;
  }

  private pendingProjectData(url: string) {
    return {
      pendingProjectUrl: url,
      pendingProjectDraftId: randomUUID(),
      pendingProjectExpiresAt: new Date(Date.now() + PENDING_PROJECT_TTL_MS),
    };
  }

  private generateToken(userId: string, email: string) {
    const isAdmin = this.checkIsAdmin(email);
    const payload = { sub: userId, email, isAdmin };
    return {
      access_token: this.jwtService.sign(payload),
      user: userId,
      isAdmin,
    };
  }
}

