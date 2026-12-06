import { HealthController } from './health.controller';
import { OperationsService, bounded } from './operations.service';
import { ServiceUnavailableException } from '@nestjs/common';
describe('Readiness', () => {
  it('returns 503 when scanner is unavailable even if database is healthy', async () => {
    const controller = new HealthController({
      readiness: jest
        .fn()
        .mockResolvedValue({
          status: 'error',
          services: { database: 'up', scanner: 'down' },
        }),
    } as any);
    await expect(controller.check()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
  it('checks Redis, active workers and paused queue', async () => {
    const queue = {
      getJobCounts: jest.fn().mockResolvedValue({ waiting: 0, active: 0 }),
      getWorkers: jest.fn().mockResolvedValue([{}]),
      isPaused: jest.fn().mockResolvedValue(false),
    };
    const service = new OperationsService(
      { $queryRaw: jest.fn().mockResolvedValue([1]) } as any,
      queue as any,
    );
    expect((await service.readiness()).status).toBe('ok');
    queue.getWorkers.mockResolvedValue([]);
    expect((await service.readiness()).status).toBe('error');
    queue.getWorkers.mockResolvedValue([{}]);
    queue.isPaused.mockResolvedValue(true);
    expect((await service.readiness()).status).toBe('error');
  });
  it('bounds a hanging dependency', async () => {
    await expect(bounded(new Promise(() => {}), 10)).rejects.toThrow(
      'Probe timeout',
    );
  });
});
