import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { ScraperService } from './scraper.service';

describe('Demo project boundaries', () => {
  const findFirst = jest.fn().mockResolvedValue(null);
  const service = new ScraperService(
    { project: { findFirst } } as unknown as PrismaService,
    new ConfigService(),
    {} as Queue,
  );
  beforeEach(() => findFirst.mockClear());

  it.each(['demo', 'demo-showcase-project'])(
    'keeps the explicit demo alias %s',
    async (id) => {
      await expect(
        service.getSingleProjectAnalytics(id, 'u1'),
      ).resolves.toMatchObject({
        activeProject: { id: 'demo-showcase-project' },
      });
      expect(findFirst).not.toHaveBeenCalled();
    },
  );

  it('does not mask missing real projects whose IDs contain demo', async () => {
    const id = 'missing-demo-project';
    const actions = [
      () => service.getSingleProjectAnalytics(id, 'u1'),
      () => service.getProjectAnalyticsHistory(id, 'u1'),
      () => service.toggleTagOnChart(id, 'u1', 'design', true),
      () => service.toggleAllTagsOnChart(id, 'u1', true),
      () => service.toggleSchedule(id, 'u1', true),
    ];
    for (const action of actions) {
      await expect(action()).rejects.toMatchObject({ status: 404 });
    }
    expect(findFirst).toHaveBeenCalledTimes(actions.length);
    for (const [query] of findFirst.mock.calls) {
      expect(query).toMatchObject({ where: { id, userId: 'u1' } });
    }
  });
});
