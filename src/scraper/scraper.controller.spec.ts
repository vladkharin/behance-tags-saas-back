import { Test, TestingModule } from '@nestjs/testing';
import { ScraperController } from './scraper.controller';
import { ScraperService } from './scraper.service';

describe('ScraperController', () => {
  let controller: ScraperController;
  let service: any;
  const confirm = jest.fn();

  beforeEach(async () => {
    service = {
      quotes: {
        confirm: confirm.mockReset().mockResolvedValue({ id: 'proj-1' }),
      },
      toggleSchedule: jest.fn().mockResolvedValue({ id: 'proj-1', isScheduled: true }),
      queueProjectAnalysis: jest.fn().mockResolvedValue({ success: true, message: 'Queued' }),
      getProjectAnalyticsHistory: jest.fn().mockResolvedValue({ history: [] }),
      getSingleProjectAnalytics: jest.fn().mockResolvedValue({ tagsMatrix: [] }),
      getProjectsOverview: jest.fn().mockResolvedValue([]),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [ScraperController],
      providers: [{ provide: ScraperService, useValue: service }],
    }).compile();

    controller = module.get<ScraperController>(ScraperController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('delegates importCase to ScraperService', async () => {
    const res = await controller.importCase('user-1', {
      id: 'quote',
      cost: 1,
      selected: ['dashboard'],
    });

    expect(res).toHaveProperty('id', 'proj-1');
    expect(confirm).toHaveBeenCalledWith('user-1', 'quote', 1, ['dashboard'], undefined);
  });

  it('delegates toggleSchedule to ScraperService', async () => {
    const res = await controller.toggleSchedule('proj-1', 'user-1', {
      isScheduled: true,
    });

    expect(res).toHaveProperty('isScheduled', true);
    expect(service.toggleSchedule).toHaveBeenCalledWith('proj-1', 'user-1', true);
  });

  it('delegates analyze to ScraperService', async () => {
    const res = await controller.analyze('proj-1', 'user-1', {
      tags: ['branding', 'ui ux'],
    });

    expect(res).toHaveProperty('success', true);
    expect(service.queueProjectAnalysis).toHaveBeenCalledWith(
      'proj-1',
      'user-1',
      ['branding', 'ui ux'],
    );
  });
});
