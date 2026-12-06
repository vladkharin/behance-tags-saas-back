import { Test, TestingModule } from '@nestjs/testing';
import { ScraperProcessor } from './scraper.processor';
import { ScraperService } from './scraper.service';
import { Job } from 'bullmq';

describe('ScraperProcessor', () => {
  let processor: ScraperProcessor;
  let scraperService: any;

  beforeEach(async () => {
    scraperService = {
      importCaseLogic: jest.fn().mockResolvedValue({ success: true }),
      analyzeProjectPositions: jest.fn().mockResolvedValue({ success: true }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ScraperProcessor,
        { provide: ScraperService, useValue: scraperService },
      ],
    }).compile();

    processor = module.get<ScraperProcessor>(ScraperProcessor);
  });

  it('should be defined', () => {
    expect(processor).toBeDefined();
  });

  it('delegates import-project job to scraperService.importCaseLogic', async () => {
    const job = {
      id: 'job-1',
      name: 'import-project',
      data: { projectId: 'p-1', url: 'https://behance.net/gallery/123/case', userId: 'u-1' },
    } as Job;

    await processor.process(job);

    expect(scraperService.importCaseLogic).toHaveBeenCalledWith(
      'p-1',
      'https://behance.net/gallery/123/case',
      'u-1',
      undefined,
    );
  });

  it('delegates analyze-project job to scraperService.analyzeProjectPositions', async () => {
    const job = {
      id: 'job-2',
      name: 'analyze-project',
      data: { projectId: 'p-2', tags: ['branding', 'design'] },
    } as Job;

    await processor.process(job);

    expect(scraperService.analyzeProjectPositions).toHaveBeenCalledWith(
      'p-2',
      ['branding', 'design'],
      undefined,
      false,
    );
  });

  it('handles unknown job name gracefully without crashing', async () => {
    const job = {
      id: 'job-3',
      name: 'unknown-action',
      data: {},
    } as Job;

    const res = await processor.process(job);

    expect(res).toBeUndefined();
    expect(scraperService.importCaseLogic).not.toHaveBeenCalled();
    expect(scraperService.analyzeProjectPositions).not.toHaveBeenCalled();
  });
});
