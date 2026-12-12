import { Test, TestingModule } from '@nestjs/testing';
import { AuthService } from './auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { MailService } from '../mail/mail.service';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { Prisma } from '@prisma/client';

describe('AuthService', () => {
  let service: AuthService;
  let prismaService: any;
  let jwtService: any;
  let mailService: any;

  beforeEach(async () => {
    prismaService = {
      user: {
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };

    jwtService = {
      sign: jest.fn().mockReturnValue('mock_jwt_token'),
    };

    mailService = {
      sendVerificationCode: jest.fn().mockResolvedValue(true),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: prismaService },
        { provide: JwtService, useValue: jwtService },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => {
              if (key === 'ADMIN_EMAILS') return 'dom.craft.digital@gmail.com, admin@test.com';
              return null;
            }),
          },
        },
        {
          provide: MailService,
          useValue: mailService,
        },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('checkIsAdmin', () => {
    it('should return true for configured admin emails', () => {
      expect(service.checkIsAdmin('dom.craft.digital@gmail.com')).toBe(true);
      expect(service.checkIsAdmin('admin@test.com')).toBe(true);
    });

    it('should return false for non-admin email', () => {
      expect(service.checkIsAdmin('user@example.com')).toBe(false);
    });
  });

  describe('register', () => {
    it('does not report a sent code when delivery failed', async () => {
      prismaService.user.findUnique.mockResolvedValue(null);
      prismaService.user.create.mockResolvedValue({ id: 'new', email: 'new@example.com' });
      mailService.sendVerificationCode.mockResolvedValue(false);
      await expect(service.register({ email: 'new@example.com', password: 'password' })).rejects.toThrow('Не удалось отправить код');
      expect(jwtService.sign).not.toHaveBeenCalled();
      expect(prismaService.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({email:'new@example.com',isEmailVerified:false,verificationCode:expect.any(String)}),data:{verificationCode:null,verificationCodeExpires:null}}));
    });
    it('should register a new user and send verification email', async () => {
      prismaService.user.findUnique.mockResolvedValue(null);
      prismaService.user.create.mockResolvedValue({
        id: 'user-1',
        email: 'new@example.com',
        name: 'New User',
      });

      const result = await service.register({
        email: 'new@example.com',
        password: 'Password123!',
        name: 'New User',
      });

      expect(result.requiresVerification).toBe(true);
      expect(result.email).toBe('new@example.com');
      expect(prismaService.user.create).toHaveBeenCalled();
      expect(mailService.sendVerificationCode).toHaveBeenCalledWith(
        'new@example.com',
        expect.any(String),
        'New User',
      );
    });

    it('should throw ConflictException if user already exists and verified', async () => {
      prismaService.user.findUnique.mockResolvedValue({
        id: 'user-2',
        email: 'existing@example.com',
        isEmailVerified: true,
      });

      await expect(
        service.register({
          email: 'existing@example.com',
          password: 'Password123!',
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('resends a pending signup code only for its original password without replacing the hash', async () => {
      const passwordHash = await bcrypt.hash('OriginalPassword123!', 10);
      prismaService.user.findUnique.mockResolvedValue({
        id: 'user-3',
        email: 'unverified@example.com',
        name: 'Unverified',
        isEmailVerified: false,
        passwordHash,
      });

      const result = await service.register({
        email: 'unverified@example.com',
        password: 'OriginalPassword123!',
      });

      expect(result.requiresVerification).toBe(true);
      expect(prismaService.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'user-3', isEmailVerified: false, passwordHash } }));
      expect(prismaService.user.updateMany.mock.calls[0][0].data).not.toHaveProperty('passwordHash');
      expect(mailService.sendVerificationCode).toHaveBeenCalled();
    });

    it('blocks pending-password takeover while preserving the original code and successful owner login', async () => {
      const originalPassword = 'OriginalPassword123!';
      const originalHash = await bcrypt.hash(originalPassword, 10);
      const pending = {
        id: 'pending-owner', email: 'owner@example.com', name: 'Owner',
        passwordHash: originalHash, isEmailVerified: false,
        verificationCode: '123456', verificationCodeExpires: new Date(Date.now() + 600000),
      };
      prismaService.user.findUnique.mockImplementation(async () => ({ ...pending }));
      prismaService.user.updateMany.mockImplementation(async ({ where, data }: any) => {
        if (where.isEmailVerified !== pending.isEmailVerified ||
            (where.passwordHash && where.passwordHash !== pending.passwordHash) ||
            (where.verificationCode && where.verificationCode !== pending.verificationCode)) return { count: 0 };
        Object.assign(pending, data);
        return { count: 1 };
      });

      await expect(service.register({ email: pending.email, password: 'AttackerPassword123!' })).rejects.toThrow(ConflictException);
      expect(prismaService.user.updateMany).not.toHaveBeenCalled();
      expect(prismaService.user.create).not.toHaveBeenCalled();
      expect(mailService.sendVerificationCode).not.toHaveBeenCalled();
      expect(pending.passwordHash).toBe(originalHash);
      expect(pending.verificationCode).toBe('123456');
      expect(jwtService.sign).not.toHaveBeenCalled();

      await expect(service.verifyEmailCode({ email: pending.email, code: '123456' })).resolves.toEqual(expect.objectContaining({ access_token: 'mock_jwt_token' }));
      await expect(service.login({ email: pending.email, password: 'AttackerPassword123!' })).rejects.toThrow(UnauthorizedException);
      await expect(service.login({ email: pending.email, password: originalPassword })).resolves.toEqual(expect.objectContaining({ user: pending.id }));
      expect(pending.passwordHash).toBe(originalHash);
    });

    it('does not send or replace a code when confirmation wins during a pending registration retry', async () => {
      const passwordHash = await bcrypt.hash('OriginalPassword123!', 10);
      prismaService.user.findUnique.mockResolvedValue({
        id: 'confirming-user', email: 'owner@example.com', passwordHash,
        isEmailVerified: false, verificationCode: '123456',
      });
      // Another request atomically consumed the OTP after findUnique but before this write.
      prismaService.user.updateMany.mockResolvedValue({ count: 0 });

      await expect(service.register({ email: 'owner@example.com', password: 'OriginalPassword123!', pendingProject: { url: 'https://behance.net/gallery/123456/Retry' } })).rejects.toThrow(ConflictException);
      expect(prismaService.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: 'confirming-user', isEmailVerified: false, passwordHash },
      }));
      expect(mailService.sendVerificationCode).not.toHaveBeenCalled();
      expect(prismaService.user.create).not.toHaveBeenCalled();
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('turns a competing first signup into a safe conflict without sending its losing code', async () => {
      prismaService.user.findUnique.mockResolvedValue(null);
      prismaService.user.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError(
        'Unique email constraint', { code: 'P2002', clientVersion: 'test', meta: { target: ['email'] } },
      ));

      await expect(service.register({ email: 'owner@example.com', password: 'AnotherPassword123!', pendingProject: { url: 'https://behance.net/gallery/123456/Losing-Draft' } })).rejects.toThrow(ConflictException);
      expect(prismaService.user.updateMany).not.toHaveBeenCalled();
      expect(mailService.sendVerificationCode).not.toHaveBeenCalled();
      expect(jwtService.sign).not.toHaveBeenCalled();
    });
  });

  describe('verifyEmailCode', () => {
    it('should throw NotFoundException if user does not exist', async () => {
      prismaService.user.findUnique.mockResolvedValue(null);

      await expect(
        service.verifyEmailCode({ email: 'missing@example.com', code: '123456' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('never issues a token for an already verified account', async () => {
      prismaService.user.findUnique.mockResolvedValue({ id: 'user-1', email: 'verified@example.com', isEmailVerified: true });
      await expect(service.verifyEmailCode({ email: 'verified@example.com', code: '000000' })).rejects.toThrow(BadRequestException);
      expect(jwtService.sign).not.toHaveBeenCalled();
      expect(prismaService.user.updateMany).not.toHaveBeenCalled();
    });

    it('does not issue a token if a concurrent request already consumed the code', async () => {
      prismaService.user.findUnique.mockResolvedValue({ id: 'user-1', email: 'test@example.com', isEmailVerified: false,
        verificationCode: '123456', verificationCodeExpires: new Date(Date.now() + 600000) });
      prismaService.user.updateMany.mockResolvedValue({ count: 0 });
      await expect(service.verifyEmailCode({ email: 'test@example.com', code: '123456' })).rejects.toThrow(BadRequestException);
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException if code is incorrect', async () => {
      prismaService.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'test@example.com',
        isEmailVerified: false,
        verificationCode: '654321',
        verificationCodeExpires: new Date(Date.now() + 600000),
      });

      await expect(
        service.verifyEmailCode({ email: 'test@example.com', code: '111111' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw BadRequestException if code expired', async () => {
      prismaService.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'test@example.com',
        isEmailVerified: false,
        verificationCode: '123456',
        verificationCodeExpires: new Date(Date.now() - 10000), // expired
      });

      await expect(
        service.verifyEmailCode({ email: 'test@example.com', code: '123456' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should successfully verify user and return token', async () => {
      prismaService.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'test@example.com',
        isEmailVerified: false,
        verificationCode: '123456',
        verificationCodeExpires: new Date(Date.now() + 600000),
      });
      prismaService.user.update.mockResolvedValue({
        id: 'user-1',
        email: 'test@example.com',
        isEmailVerified: true,
      });

      const res = await service.verifyEmailCode({
        email: 'test@example.com',
        code: '123456',
      });

      expect(res.access_token).toBe('mock_jwt_token');
      expect(prismaService.user.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ isEmailVerified: false, verificationCode: '123456' }),
          data: expect.objectContaining({ isEmailVerified: true, verificationCode: null }),
        }),
      );
    });
  });

  describe('resendVerificationCode', () => {
    it('should throw NotFoundException if user not found', async () => {
      prismaService.user.findUnique.mockResolvedValue(null);

      await expect(
        service.resendVerificationCode({ email: 'notfound@example.com' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw BadRequestException if user already verified', async () => {
      prismaService.user.findUnique.mockResolvedValue({
        email: 'verified@example.com',
        isEmailVerified: true,
      });

      await expect(
        service.resendVerificationCode({ email: 'verified@example.com' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw BadRequestException if requested too soon (< 60s)', async () => {
      prismaService.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'spam@example.com',
        isEmailVerified: false,
        verificationCodeExpires: new Date(Date.now() + 14.5 * 60 * 1000),
      });

      await expect(
        service.resendVerificationCode({ email: 'spam@example.com' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should send new code if cooldown passed', async () => {
      prismaService.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'ok@example.com',
        isEmailVerified: false,
        verificationCodeExpires: new Date(Date.now() + 10 * 60 * 1000),
      });
      prismaService.user.update.mockResolvedValue({});

      const res = await service.resendVerificationCode({ email: 'ok@example.com' });
      expect(res.success).toBe(true);
      expect(mailService.sendVerificationCode).toHaveBeenCalled();
    });
  });

  describe('login', () => {
    it('should throw UnauthorizedException if user not found', async () => {
      prismaService.user.findUnique.mockResolvedValue(null);

      await expect(
        service.login({ email: 'missing@example.com', password: '123' }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should throw UnauthorizedException if password does not match', async () => {
      const hash = await bcrypt.hash('CorrectPassword123', 10);
      prismaService.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'user@example.com',
        passwordHash: hash,
      });

      await expect(
        service.login({ email: 'user@example.com', password: 'WrongPassword' }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should throw ForbiddenException if email not verified and send new OTP', async () => {
      const hash = await bcrypt.hash('Password123', 10);
      prismaService.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'unverified@example.com',
        passwordHash: hash,
        isEmailVerified: false,
      });
      prismaService.user.update.mockResolvedValue({});

      await expect(
        service.login({ email: 'unverified@example.com', password: 'Password123' }),
      ).rejects.toThrow(ForbiddenException);

      expect(mailService.sendVerificationCode).toHaveBeenCalled();
    });

    it('should return token if login credentials valid', async () => {
      const hash = await bcrypt.hash('CorrectPassword123', 10);
      prismaService.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'user@example.com',
        passwordHash: hash,
        isEmailVerified: true,
      });

      const res = await service.login({
        email: 'user@example.com',
        password: 'CorrectPassword123',
      });

      expect(res.access_token).toBe('mock_jwt_token');
      expect(res.user).toBe('user-1');
    });
  });

  describe('getProfile', () => {
    it('should throw UnauthorizedException if user not found', async () => {
      prismaService.user.findUnique.mockResolvedValue(null);

      await expect(service.getProfile('unknown-id')).rejects.toThrow(UnauthorizedException);
    });

    it('should return profile with isAdmin set correctly', async () => {
      prismaService.user.findUnique.mockResolvedValue({
        id: 'admin-id',
        email: 'dom.craft.digital@gmail.com',
        name: 'Admin Vlad',
        plan: 'PRO_STREAM',
        tagBalance: 5000,
        isEmailVerified: true,
      });

      const profile = await service.getProfile('admin-id');
      expect(profile.email).toBe('dom.craft.digital@gmail.com');
      expect(profile.isAdmin).toBe(true);
    });
  });
});
