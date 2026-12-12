import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { User } from '@prisma/client';
import request from 'supertest';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtStrategy } from './strategies/jwt.strategy';
import { PrismaService } from '../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import { EventsService } from '../events/events.service';
import {
  isPendingProjectDraftId,
  PENDING_PROJECT_TTL_MS,
} from './pending-project';

const SECRET = 'isolated-local-test-secret-at-least-thirty-two-characters';
const URL_A = 'https://www.behance.net/gallery/123456/Private-Link';
const URL_B = 'https://www.behance.net/gallery/234567/Other-Link';
const PASSWORD = 'Original-Password-123!';
const emptyDraft = {
  pendingProjectUrl: null,
  pendingProjectDraftId: null,
  pendingProjectExpiresAt: null,
};

// Persistence, mail and analytics are in-memory fakes. The HTTP boundary,
// production validation pipe, JWT strategy, controller and AuthService are real.
type UserWhere = Partial<{
  [K in keyof User]: User[K] | { lte?: Date; gt?: Date; not?: User[K] };
}>;
type FindUser = {
  where: UserWhere;
  select?: Partial<Record<keyof User, boolean>>;
};

function persistence() {
  const users = new Map<string, User>();
  const matches = (user: User, where: UserWhere) =>
    (Object.entries(where) as [keyof User, UserWhere[keyof User]][]).every(
      ([key, condition]) => {
        if (
          condition &&
          typeof condition === 'object' &&
          !(condition instanceof Date)
        ) {
          const current = user[key];
          if (
            'lte' in condition &&
            !(
              current instanceof Date &&
              condition.lte instanceof Date &&
              current <= condition.lte
            )
          )
            return false;
          if (
            'gt' in condition &&
            !(
              current instanceof Date &&
              condition.gt instanceof Date &&
              current > condition.gt
            )
          )
            return false;
          if ('not' in condition && user[key] === condition.not) return false;
          return true;
        }
        return user[key] === condition;
      },
    );
  const prisma = {
    user: {
      findUnique: jest.fn(({ where, select }: FindUser) => {
        const user = [...users.values()].find((item) => matches(item, where));
        if (!user) return Promise.resolve(null);
        if (!select) return Promise.resolve({ ...user });
        const selected: Record<string, unknown> = {};
        for (const key of Object.keys(select) as (keyof User)[])
          selected[key] = user[key];
        return Promise.resolve(selected);
      }),
      create: jest.fn(
        ({
          data,
        }: {
          data: Pick<User, 'email' | 'passwordHash'> & Partial<User>;
        }) => {
          const user: User = {
            id: randomUUID(),
            createdAt: new Date(),
            updatedAt: new Date(),
            name: null,
            plan: 'FREE',
            tagBalance: 90,
            planExpiresAt: null,
            isEmailVerified: false,
            verificationCode: null,
            verificationCodeExpires: null,
            ...emptyDraft,
            ...data,
          };
          users.set(user.id, user);
          return Promise.resolve({ ...user });
        },
      ),
      update: jest.fn(
        ({ where, data }: { where: UserWhere; data: Partial<User> }) => {
          const user = [...users.values()].find((item) => matches(item, where));
          if (!user) return Promise.reject(new Error('Missing mocked user'));
          Object.assign(user, data);
          return Promise.resolve({ ...user });
        },
      ),
      updateMany: jest.fn(
        ({ where, data }: { where: UserWhere; data: Partial<User> }) => {
          let count = 0;
          for (const user of users.values())
            if (matches(user, where)) {
              Object.assign(user, data);
              count++;
            }
          return Promise.resolve({ count });
        },
      ),
    },
  };
  return { users, prisma };
}

describe('Account-bound signup project handoff', () => {
  let app: INestApplication<Server>;
  let service: AuthService;
  let jwt: JwtService;
  let state: ReturnType<typeof persistence>;
  const mail = {
    sendVerificationCode: jest.fn<
      Promise<boolean>,
      [string, string, string | undefined]
    >(),
  };
  const events = {
    registered: jest.fn<
      Promise<void>,
      [
        Pick<User, 'id' | 'email' | 'createdAt'>,
        {
          visitorId?: string;
          acquisitionSource?: string;
          acquisitionLandingPath?: string;
          analyticsInternal?: boolean;
        },
      ]
    >(),
    record: jest.fn<Promise<void>, [string, string, string]>(),
  };
  const signup = (
    email = 'owner@example.test',
    pendingProject: unknown = { url: URL_A },
  ) =>
    request(app.getHttpServer())
      .post('/auth/register')
      .send({
        email,
        password: PASSWORD,
        ...(pendingProject === undefined ? {} : { pendingProject }),
        visitorId: '11111111-1111-4111-8111-111111111111',
        acquisitionSource: 'behance',
        acquisitionLandingPath: '/demo',
      });
  const owner = () => [...state.users.values()][0];
  const bearer = (user: Pick<User, 'id' | 'email'>) =>
    `Bearer ${jwt.sign({ sub: user.id, email: user.email })}`;

  beforeEach(async () => {
    state = persistence();
    mail.sendVerificationCode.mockReset().mockResolvedValue(true);
    events.registered.mockReset().mockResolvedValue(undefined);
    events.record.mockReset().mockResolvedValue(undefined);
    const module = await Test.createTestingModule({
      imports: [
        PassportModule,
        JwtModule.register({
          secret: SECRET,
          signOptions: { expiresIn: '7d' },
        }),
        ThrottlerModule.forRoot([{ ttl: 60000, limit: 100 }]),
      ],
      controllers: [AuthController],
      providers: [
        AuthService,
        JwtStrategy,
        { provide: PrismaService, useValue: state.prisma },
        { provide: MailService, useValue: mail },
        { provide: EventsService, useValue: events },
        {
          provide: ConfigService,
          useValue: new ConfigService({ JWT_SECRET: SECRET }),
        },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
      ],
    }).compile();
    app = module.createNestApplication<INestApplication<Server>>();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: false,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();
    service = module.get(AuthService);
    jwt = module.get(JwtService);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await app.close();
  });

  it('recovers the private canonical draft after OTP in a fresh authenticated client, then clears once', async () => {
    const before = Date.now();
    const registered = await signup('owner@example.test', {
      url: 'https://behance.net/gallery/123456/Private-Link?tracking_source=demo#part',
      draftId: 'untrusted',
      expiresAt: '2099-01-01',
      userId: 'other',
    }).expect(201);
    expect(registered.body).toEqual({
      requiresVerification: true,
      email: 'owner@example.test',
      message: expect.any(String) as unknown,
    });
    const user = owner();
    expect(user.pendingProjectUrl).toBe(URL_A);
    expect(isPendingProjectDraftId(user.pendingProjectDraftId)).toBe(true);
    const expiresAt = user.pendingProjectExpiresAt;
    if (!expiresAt) throw new Error('Expected persisted draft expiry');
    expect(expiresAt.getTime()).toBeGreaterThanOrEqual(
      before + PENDING_PROJECT_TTL_MS,
    );
    expect(expiresAt.getTime()).toBeLessThanOrEqual(
      Date.now() + PENDING_PROJECT_TTL_MS,
    );
    expect(mail.sendVerificationCode).toHaveBeenCalledWith(
      user.email,
      user.verificationCode,
      undefined,
    );
    await request(app.getHttpServer()).get('/auth/me').expect(401);
    await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', bearer(user))
      .expect(401);
    const confirmed = await request(app.getHttpServer())
      .post('/auth/verify-code')
      .send({ email: user.email, code: user.verificationCode })
      .expect(201);
    const confirmedBody = confirmed.body as { access_token: string };
    expect(Object.keys(confirmedBody).sort()).toEqual([
      'access_token',
      'isAdmin',
      'user',
    ]);
    expect(JSON.stringify(confirmed.body)).not.toContain('Private-Link');
    const token = `Bearer ${confirmedBody.access_token}`;
    const profile = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', token)
      .expect(200)
      .expect('Cache-Control', 'no-store');
    const profileBody = profile.body as { pendingProject: { draftId: string } };
    expect(profileBody.pendingProject).toEqual({
      url: URL_A,
      draftId: user.pendingProjectDraftId,
      expiresAt: expiresAt.toISOString(),
    });
    expect(profile.body).not.toHaveProperty('pendingProjectUrl');
    expect(profile.body).not.toHaveProperty('passwordHash');
    expect(profile.body).not.toHaveProperty('verificationCode');
    expect(events.registered).toHaveBeenCalledTimes(1);
    expect(events.registered.mock.calls[0]).toEqual([
      { id: user.id, email: user.email, createdAt: user.createdAt },
      {
        visitorId: '11111111-1111-4111-8111-111111111111',
        acquisitionSource: 'behance',
        acquisitionLandingPath: '/demo',
        analyticsInternal: undefined,
      },
    ]);
    expect(JSON.stringify(events.registered.mock.calls)).not.toMatch(
      /Private-Link|pendingProject|password|verificationCode/,
    );
    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: user.email, password: PASSWORD })
      .expect(201);
    expect(Object.keys(login.body as Record<string, unknown>).sort()).toEqual([
      'access_token',
      'isAdmin',
      'user',
    ]);
    const generation = profileBody.pendingProject.draftId;
    await request(app.getHttpServer())
      .delete('/auth/pending-project')
      .set('Authorization', token)
      .send({ draftId: generation })
      .expect(200)
      .expect('Cache-Control', 'no-store')
      .expect({ cleared: true });
    await request(app.getHttpServer())
      .delete('/auth/pending-project')
      .set('Authorization', token)
      .send({ draftId: generation })
      .expect(200)
      .expect({ cleared: false });
    expect(
      (
        await request(app.getHttpServer())
          .get('/auth/me')
          .set('Authorization', token)
          .expect(200)
      ).body as { pendingProject: unknown },
    ).toMatchObject({ pendingProject: null });
  });

  it('requires original password to replace a pending draft, keeps it without input, and keeps attribution first-touch', async () => {
    await signup().expect(201);
    const user = owner();
    const original = {
      url: user.pendingProjectUrl,
      id: user.pendingProjectDraftId,
      expires: user.pendingProjectExpiresAt,
    };
    await request(app.getHttpServer())
      .post('/auth/register')
      .send({
        email: user.email,
        password: 'attacker-password',
        pendingProject: { url: URL_B },
      })
      .expect(409);
    expect(user.pendingProjectDraftId).toBe(original.id);
    await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email: user.email, password: PASSWORD })
      .expect(201);
    expect([
      user.pendingProjectUrl,
      user.pendingProjectDraftId,
      user.pendingProjectExpiresAt,
    ]).toEqual([original.url, original.id, original.expires]);
    await signup(user.email, { url: URL_B }).expect(201);
    expect(user.pendingProjectUrl).toBe(URL_B);
    expect(isPendingProjectDraftId(user.pendingProjectDraftId)).toBe(true);
    expect(user.pendingProjectDraftId).not.toBe(original.id);
    const replacedId = user.pendingProjectDraftId;
    await signup(user.email, { url: URL_B }).expect(201);
    expect(user.pendingProjectDraftId).not.toBe(replacedId);
    expect(events.registered).toHaveBeenCalledTimes(1);
    user.isEmailVerified = true;
    const currentId = user.pendingProjectDraftId;
    await signup(user.email).expect(409);
    expect(user.pendingProjectDraftId).toBe(currentId);
  });

  it('never clears another owner or a newer generation, ignoring caller supplied owner IDs', async () => {
    await signup().expect(201);
    const first = owner();
    const old = first.pendingProjectDraftId;
    await signup(first.email, { url: URL_B }).expect(201);
    const current = first.pendingProjectDraftId;
    first.isEmailVerified = true;
    const second = {
      ...first,
      id: randomUUID(),
      email: 'other@example.test',
      ...emptyDraft,
    };
    state.users.set(second.id, second);
    await request(app.getHttpServer())
      .delete('/auth/pending-project')
      .send({ draftId: current })
      .expect(401);
    await request(app.getHttpServer())
      .delete('/auth/pending-project')
      .set('Authorization', bearer(second))
      .send({ draftId: current, userId: first.id })
      .expect(200)
      .expect({ cleared: false });
    await request(app.getHttpServer())
      .delete('/auth/pending-project')
      .set('Authorization', bearer(first))
      .send({ draftId: old })
      .expect(200)
      .expect({ cleared: false });
    expect(first.pendingProjectDraftId).toBe(current);
    await request(app.getHttpServer())
      .delete('/auth/pending-project')
      .set('Authorization', bearer(first))
      .send({ draftId: current, userId: second.id })
      .expect(200)
      .expect({ cleared: true });
    expect(first.pendingProjectUrl).toBeNull();
  });

  it('does not send mail or write accounts for malformed inputs and keeps legacy registration working', async () => {
    for (const pendingProject of [
      null,
      { url: 123 },
      { url: 'https://evil.example/gallery/123456' },
      { url: `${URL_A}${'a'.repeat(2048)}` },
    ])
      await signup('bad@example.test', pendingProject).expect(400);
    expect(mail.sendVerificationCode).not.toHaveBeenCalled();
    expect(state.prisma.user.create).not.toHaveBeenCalled();
    await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email: 'legacy@example.test', password: PASSWORD })
      .expect(201);
    expect(owner()).toMatchObject(emptyDraft);
    await expect(
      service.register({
        email: 'direct@example.test',
        password: PASSWORD,
        pendingProject: { url: 123 as unknown as string },
      }),
    ).rejects.toThrow('Укажите ссылку');
    expect(state.prisma.user.create).toHaveBeenCalledTimes(1);
  });

  it('preserves the account draft across mail failure, resend, unverified login and later OTP confirmation', async () => {
    mail.sendVerificationCode.mockResolvedValueOnce(false);
    await signup().expect(503);
    const user = owner();
    const id = user.pendingProjectDraftId;
    expect(user.verificationCode).toBeNull();
    expect(user.pendingProjectUrl).toBe(URL_A);
    await request(app.getHttpServer())
      .post('/auth/resend-code')
      .send({ email: user.email })
      .expect(201);
    await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: user.email, password: PASSWORD })
      .expect(403);
    expect(user.pendingProjectDraftId).toBe(id);
    await request(app.getHttpServer())
      .post('/auth/verify-code')
      .send({ email: user.email, code: user.verificationCode })
      .expect(201);
    expect(user.pendingProjectDraftId).toBe(id);
  });

  it('hides expired drafts and lazy cleanup cannot erase a concurrent newer save', async () => {
    await signup().expect(201);
    const user = owner();
    user.isEmailVerified = true;
    user.pendingProjectExpiresAt = new Date(Date.now() - 1);
    const snapshot = { ...user };
    const originalFind = state.prisma.user.findUnique.getMockImplementation()!;
    let replaced = false;
    state.prisma.user.findUnique.mockImplementation(async (args) => {
      const result = await originalFind(args);
      if (args.select?.pendingProjectUrl && !replaced) {
        replaced = true;
        Object.assign(user, {
          pendingProjectUrl: URL_B,
          pendingProjectDraftId: randomUUID(),
          pendingProjectExpiresAt: new Date(
            Date.now() + PENDING_PROJECT_TTL_MS,
          ),
        });
      }
      return result;
    });
    expect(
      (
        await request(app.getHttpServer())
          .get('/auth/me')
          .set('Authorization', bearer(user))
          .expect(200)
      ).body as { pendingProject: unknown },
    ).toMatchObject({ pendingProject: null });
    expect(user.pendingProjectUrl).toBe(URL_B);
    expect(user.pendingProjectDraftId).not.toBe(snapshot.pendingProjectDraftId);
    user.pendingProjectExpiresAt = new Date(Date.now() - 1);
    expect(
      (
        await request(app.getHttpServer())
          .get('/auth/me')
          .set('Authorization', bearer(user))
          .expect(200)
      ).body as { pendingProject: unknown },
    ).toMatchObject({ pendingProject: null });
    expect(user).toMatchObject(emptyDraft);
  });

  it('preserves the legacy unverified profile projection while hiding every draft field', async () => {
    await signup().expect(201);
    const user = owner();
    const profile = await service.getProfile(user.id);
    expect(profile).toEqual({
      id: user.id,
      email: user.email,
      name: user.name,
      plan: user.plan,
      tagBalance: user.tagBalance,
      planExpiresAt: user.planExpiresAt,
      createdAt: user.createdAt,
      isEmailVerified: false,
      isAdmin: false,
      pendingProject: null,
    });
    expect(JSON.stringify(profile)).not.toContain('Private-Link');
    expect(profile).not.toHaveProperty('pendingProjectUrl');
    expect(profile).not.toHaveProperty('pendingProjectDraftId');
    expect(profile).not.toHaveProperty('pendingProjectExpiresAt');
    expect(user.pendingProjectUrl).toBe(URL_A);
    user.pendingProjectExpiresAt = new Date(Date.now() - 1);
    expect(await service.getProfile(user.id)).toEqual(profile);
    expect(user.pendingProjectUrl).toBe(URL_A);
    expect(state.prisma.user.updateMany).not.toHaveBeenCalled();
  });

  it('returns the profile with logical expiry when lazy cleanup fails and logs no private diagnostics', async () => {
    await signup().expect(201);
    const user = owner();
    user.isEmailVerified = true;
    user.pendingProjectExpiresAt = new Date(Date.now() - 1);
    const originalUpdate =
      state.prisma.user.updateMany.getMockImplementation()!;
    state.prisma.user.updateMany.mockImplementation((args) => {
      if (args.where.pendingProjectExpiresAt)
        return Promise.reject(new Error(`Prisma arguments: ${URL_A}`));
      return originalUpdate(args);
    });
    const logged = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const response = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', bearer(user))
      .expect(200)
      .expect('Cache-Control', 'no-store');
    expect(response.body as Record<string, unknown>).toMatchObject({
      id: user.id,
      email: user.email,
      pendingProject: null,
    });
    expect(JSON.stringify(response.body)).not.toContain('Private-Link');
    expect(logged.mock.calls).toEqual([
      ['Could not expire pending project draft'],
    ]);
    expect(JSON.stringify(logged.mock.calls)).not.toContain('Private-Link');
    expect(user.pendingProjectUrl).toBe(URL_A);
  });

  it('hourly cleanup removes only expired draft fields, with generic failure logging', async () => {
    await signup().expect(201);
    const active = owner();
    const expired = {
      ...active,
      id: randomUUID(),
      email: 'expired@example.test',
      pendingProjectExpiresAt: new Date(Date.now() - 1),
    };
    state.users.set(expired.id, expired);
    const originalHash = expired.passwordHash;
    await service.clearExpiredPendingProjects();
    expect(active.pendingProjectUrl).toBe(URL_A);
    expect(expired).toMatchObject({
      ...emptyDraft,
      email: 'expired@example.test',
      passwordHash: originalHash,
      plan: 'FREE',
      tagBalance: 90,
    });
    expect(state.users.size).toBe(2);
    state.prisma.user.updateMany.mockRejectedValueOnce(new Error(URL_A));
    const logged = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    await service.clearExpiredPendingProjects();
    expect(logged).toHaveBeenCalledWith(
      'Could not expire pending project drafts',
    );
    expect(JSON.stringify(logged.mock.calls)).not.toContain('Private-Link');
  });

  it('does not expose private URL arguments from failed database writes to HTTP or error logging', async () => {
    const logged = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    state.prisma.user.create.mockRejectedValueOnce(
      new Error(`Prisma arguments: ${URL_A}`),
    );
    const failedNew = await signup().expect(503);
    expect(JSON.stringify(failedNew.body)).not.toContain('Private-Link');
    await signup().expect(201);
    state.prisma.user.updateMany.mockRejectedValueOnce(
      new Error(`Prisma arguments: ${URL_B}`),
    );
    const failedRepeat = await signup('owner@example.test', {
      url: URL_B,
    }).expect(503);
    expect(JSON.stringify(failedRepeat.body)).not.toContain('Other-Link');
    expect(logged).not.toHaveBeenCalled();
    expect(owner().pendingProjectUrl).toBe(URL_A);
  });

  it('applies the existing public auth throttles and explicit clear throttle', async () => {
    await signup().expect(201);
    const user = owner();
    user.isEmailVerified = true;
    for (let i = 0; i < 20; i++)
      await request(app.getHttpServer())
        .delete('/auth/pending-project')
        .set('Authorization', bearer(user))
        .send({ draftId: randomUUID() })
        .expect(200);
    await request(app.getHttpServer())
      .delete('/auth/pending-project')
      .set('Authorization', bearer(user))
      .send({ draftId: randomUUID() })
      .expect(429);
    const fields = [
      ['register', 10],
      ['verifyCode', 10],
      ['resendCode', 5],
      ['login', 10],
      ['clearPendingProject', 20],
    ] as const;
    for (const [method, limit] of fields) {
      const endpoint = Object.getOwnPropertyDescriptor(
        AuthController.prototype,
        method,
      )?.value as object;
      expect(Reflect.getMetadata('THROTTLER:LIMITdefault', endpoint)).toBe(
        limit,
      );
      expect(Reflect.getMetadata('THROTTLER:TTLdefault', endpoint)).toBe(60000);
    }
  });
});
