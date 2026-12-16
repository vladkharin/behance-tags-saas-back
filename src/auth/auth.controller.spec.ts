import { Test, TestingModule } from '@nestjs/testing';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';

describe('AuthController', () => {
  let controller: AuthController;
  let authService: any;

  beforeEach(async () => {
    authService = {
      register: jest.fn().mockResolvedValue({ message: 'Code sent' }),
      verifyEmailCode: jest.fn().mockResolvedValue({
        token: 'jwt-token-123',
        user: { id: 'u-1', email: 'test@example.com', plan: 'FREE' },
      }),
      login: jest.fn().mockResolvedValue({ token: 'jwt-token-123' }),
      getProfile: jest.fn().mockResolvedValue({
        id: 'u-1',
        email: 'test@example.com',
        plan: 'FREE',
        isAdmin: false,
      }),
      clearPendingProject: jest.fn().mockResolvedValue({ cleared: true }),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [{ provide: AuthService, useValue: authService }],
    }).compile();

    controller = module.get<AuthController>(AuthController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('delegates registration to AuthService', async () => {
    const dto = {
      email: 'new@example.com',
      name: 'New User',
      password: 'synthetic-only-123',
    };
    const res = await controller.register(dto);
    expect(res).toEqual({ message: 'Code sent' });
    expect(authService.register).toHaveBeenCalledWith(dto);
  });

  it('delegates code verification to AuthService', async () => {
    const dto = { email: 'test@example.com', code: '123456' };
    const res = await controller.verifyCode(dto);
    expect(res).toHaveProperty('token');
    expect(authService.verifyEmailCode).toHaveBeenCalledWith(dto);
  });

  it('fetches authenticated user profile via getProfile', async () => {
    const req = { user: { id: 'u-1' } };
    const res = await controller.getProfile(req);
    expect(res).toHaveProperty('email', 'test@example.com');
    expect(authService.getProfile).toHaveBeenCalledWith('u-1');
  });

  it('clears only the authenticated owner and submitted generation', async () => {
    const dto = { draftId: '11111111-1111-4111-8111-111111111111' };
    expect(
      await controller.clearPendingProject({ user: { id: 'u-1' } }, dto),
    ).toEqual({ cleared: true });
    expect(authService.clearPendingProject).toHaveBeenCalledWith('u-1', dto);
  });
});
