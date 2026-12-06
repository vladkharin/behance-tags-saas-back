import { JwtStrategy } from './jwt.strategy';
import { jwtSecret } from '../jwt-secret';

describe('JWT configuration and account status', () => {
  const config = { get: () => 'a-strong-test-secret-with-at-least-32-characters' };
  it('fails closed without a configured signing secret', () => {
    expect(() => jwtSecret({ get: () => undefined } as any)).toThrow('JWT_SECRET');
    expect(() => jwtSecret({ get: () => 'short' } as any)).toThrow('JWT_SECRET');
  });
  it('rejects a token belonging to an unverified account', async () => {
    const prisma = { user: { updateMany: jest.fn(), findUnique: jest.fn().mockResolvedValue({ id: 'u1', isEmailVerified: false }) } };
    const strategy = new JwtStrategy(prisma as any, config as any);
    await expect(strategy.validate({ sub: 'u1', email: 'u1@example.com' })).rejects.toThrow();
  });
  it('expires the authenticated owner’s paid plan before granting access', async () => {
    const prisma = { user: { updateMany: jest.fn(), findUnique: jest.fn().mockResolvedValue({ id: 'u1', email: 'u1@example.com', isEmailVerified: true }) } };
    const strategy = new JwtStrategy(prisma as any, config as any);
    await expect(strategy.validate({ sub: 'u1', email: 'u1@example.com' })).resolves.toEqual({ id: 'u1', email: 'u1@example.com' });
    expect(prisma.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'u1', plan: { not: 'FREE' }, planExpiresAt: { lte: expect.any(Date) } }, data: { plan: 'FREE', planExpiresAt: null } }));
  });
});
