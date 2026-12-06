import { HealthController } from './health.controller';
import { ServiceUnavailableException } from '@nestjs/common';

describe('Health status', () => {
  it('returns an HTTP failure when the database is unavailable', async () => {
    const controller = new HealthController({} as any, { $queryRaw: jest.fn().mockRejectedValue(new Error('offline')) } as any);
    await expect(controller.check()).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
