import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AdminGuard } from './admin.guard';

describe('AdminGuard', () => {
  let guard: AdminGuard;
  let configService: any;

  const mockExecutionContext = (user?: any): ExecutionContext => {
    return {
      switchToHttp: () => ({
        getRequest: () => ({ user }),
      }),
    } as unknown as ExecutionContext;
  };

  beforeEach(() => {
    configService = {
      get: jest.fn((key: string) => {
        if (key === 'ADMIN_EMAILS') return 'custom.admin@beranked.com, second.admin@beranked.com';
        return null;
      }),
    };
    guard = new AdminGuard(configService as ConfigService);
  });

  it('should be defined', () => {
    expect(guard).toBeDefined();
  });

  it('should throw UnauthorizedException if user is missing in request', () => {
    const context = mockExecutionContext(undefined);
    expect(() => guard.canActivate(context)).toThrow(UnauthorizedException);
  });

  it('should throw UnauthorizedException if user has no email', () => {
    const context = mockExecutionContext({ id: 'user-1' });
    expect(() => guard.canActivate(context)).toThrow(UnauthorizedException);
  });

  it('should throw ForbiddenException for regular user email', () => {
    const context = mockExecutionContext({ id: 'user-1', email: 'regular@user.com' });
    expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
  });

  it('should allow access for default owner email', () => {
    const context = mockExecutionContext({ id: 'owner-id', email: 'dom.craft.digital@gmail.com' });
    expect(guard.canActivate(context)).toBe(true);
  });

  it('should allow access for configured admin email (case-insensitive)', () => {
    const context = mockExecutionContext({ id: 'admin-id', email: 'CUSTOM.ADMIN@beranked.com' });
    expect(guard.canActivate(context)).toBe(true);
  });
});
