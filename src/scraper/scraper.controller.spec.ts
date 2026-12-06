import { Test, TestingModule } from '@nestjs/testing';
import { ScraperController } from './scraper.controller';
import { ScraperService } from './scraper.service';

describe('ScraperController', () => {
  let controller: ScraperController;
  let service: any;

  beforeEach(async () => {
    service = {
      queueImportCase: jest.fn().mockResolvedValue({ id: 'proj-1', url: 'https://behance.net/gallery/1/test' }),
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
      url: 'https://behance.net/gallery/1/test',
    });

    expect(res).toHaveProperty('id', 'proj-1');
    expect(service.queueImportCase).toHaveBeenCalledWith(
      'https://behance.net/gallery/1/test',
      'user-1',
      undefined,
    );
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
