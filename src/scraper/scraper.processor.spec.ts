import { ScraperProcessor } from './scraper.processor';
import type { ScraperJobData } from './scraper.processor';
import { ScraperService } from './scraper.service';
import { Job } from 'bullmq';

describe('ScraperProcessor', () => {
  let processor: ScraperProcessor;
  let scraperService: {
    importCaseLogic: jest.Mock<Promise<{ success: boolean }>, unknown[]>;
    analyzeProjectPositions: jest.Mock<
      Promise<{ success: boolean }>,
      unknown[]
    >;
  };

  beforeEach(() => {
    scraperService = {
      importCaseLogic: jest
        .fn<Promise<{ success: boolean }>, unknown[]>()
        .mockResolvedValue({ success: true }),
      analyzeProjectPositions: jest
        .fn<Promise<{ success: boolean }>, unknown[]>()
        .mockResolvedValue({ success: true }),
    };

    processor = new ScraperProcessor(
      scraperService as unknown as ScraperService,
    );
  });

  it('should be defined', () => {
    expect(processor).toBeDefined();
  });

  it('delegates import-project job to scraperService.importCaseLogic', async () => {
    const job = {
      id: 'job-1',
      name: 'import-project',
      data: {
        projectId: 'p-1',
        url: 'https://behance.net/gallery/123/case',
        userId: 'u-1',
      },
    } as Job<ScraperJobData, unknown, string>;

    await processor.process(job);

    expect(scraperService.importCaseLogic).toHaveBeenCalledWith(
      'p-1',
      'https://behance.net/gallery/123/case',
      'u-1',
      undefined,
      undefined,
      undefined,
    );
  });

  it('delegates analyze-project job to scraperService.analyzeProjectPositions', async () => {
    const job = {
      id: 'job-2',
      name: 'analyze-project',
      data: { projectId: 'p-2', tags: ['branding', 'design'] },
    } as Job<ScraperJobData, unknown, string>;

    await processor.process(job);

    expect(scraperService.analyzeProjectPositions).toHaveBeenCalledWith(
      'p-2',
      ['branding', 'design'],
      undefined,
      false,
      undefined,
    );
  });

  it('carries the explicit import opt-in and expected native set', async () => {
    await processor.process({
      id: 'native-import',
      name: 'import-project',
      timestamp: 12345,
      data: {
        projectId: 'p-1',
        url: 'https://behance.net/gallery/123/case',
        userId: 'u-1',
        replaceNativeSelectionOnSuccess: true,
        expectedNativeTags: [' # UI   UX '],
      },
    } as Job<ScraperJobData, unknown, string>);
    expect(scraperService.importCaseLogic).toHaveBeenCalledWith(
      'p-1',
      'https://behance.net/gallery/123/case',
      'u-1',
      undefined,
      {
        replaceNativeSelectionOnSuccess: true,
        expectedNativeTags: ['ui ux'],
      },
      12345,
    );
  });

  it('carries only a validated explicit native selection to the analysis', async () => {
    await processor.process({
      id: 'native-analysis',
      name: 'analyze-project',
      timestamp: 12345,
      data: {
        projectId: 'p-2',
        initiatedByUser: true,
        nativeSelection: {
          replaceNativeSelectionOnSuccess: true,
          nativeTags: [' Design ', 'UI UX'],
        },
      },
    } as Job<ScraperJobData, unknown, string>);
    expect(scraperService.analyzeProjectPositions).toHaveBeenCalledWith(
      'p-2',
      undefined,
      12345,
      true,
      {
        replaceNativeSelectionOnSuccess: true,
        nativeTags: ['design', 'ui ux'],
      },
    );
  });

  it.each([
    { replaceNativeSelectionOnSuccess: 'true' },
    { replaceNativeSelectionOnSuccess: false },
    { expectedNativeTags: ['design'] },
    { replaceNativeSelectionOnSuccess: true, expectedNativeTags: [] },
  ])(
    'rejects a malformed internal import payload before service calls: %p',
    async (data) => {
      await expect(
        processor.process({ name: 'import-project', data } as Job<
          ScraperJobData,
          unknown,
          string
        >),
      ).rejects.toThrow();
      expect(scraperService.importCaseLogic).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, null, 0, -1, NaN, Infinity, 123.5, '123'])(
    'rejects invalid import anchors before calling the service: %p',
    async (timestamp) => {
      await expect(
        processor.process({
          name: 'import-project',
          timestamp,
          data: {
            projectId: 'p-1',
            url: 'https://behance.net/gallery/123/case',
            userId: 'u-1',
            replaceNativeSelectionOnSuccess: true,
          },
        } as unknown as Job<ScraperJobData, unknown, string>),
      ).rejects.toThrow('timestamp');
      expect(scraperService.importCaseLogic).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, null, 0, -1, NaN, Infinity, 123.5, '123'])(
    'rejects invalid native analysis anchors before calling the service: %p',
    async (timestamp) => {
      await expect(
        processor.process({
          name: 'analyze-project',
          timestamp,
          data: {
            projectId: 'p-1',
            nativeSelection: {
              replaceNativeSelectionOnSuccess: true,
              nativeTags: ['design'],
            },
          },
        } as unknown as Job<ScraperJobData, unknown, string>),
      ).rejects.toThrow('timestamp');
      expect(scraperService.analyzeProjectPositions).not.toHaveBeenCalled();
    },
  );

  it.each([
    { nativeTags: ['design'] },
    { replaceNativeSelectionOnSuccess: false, nativeTags: ['design'] },
    { replaceNativeSelectionOnSuccess: true, nativeTags: [] },
    { replaceNativeSelectionOnSuccess: true, nativeTags: ['design'], extra: 1 },
  ])(
    'rejects a malformed native analysis payload before service calls: %p',
    async (nativeSelection) => {
      await expect(
        processor.process({
          name: 'analyze-project',
          data: { nativeSelection },
        } as Job<ScraperJobData, unknown, string>),
      ).rejects.toThrow();
      expect(scraperService.analyzeProjectPositions).not.toHaveBeenCalled();
    },
  );

  it('handles unknown job name gracefully without crashing', async () => {
    const job = {
      id: 'job-3',
      name: 'unknown-action',
      data: {},
    } as Job<ScraperJobData, unknown, string>;

    const res = await processor.process(job);

    expect(res).toBeUndefined();
    expect(scraperService.importCaseLogic).not.toHaveBeenCalled();
    expect(scraperService.analyzeProjectPositions).not.toHaveBeenCalled();
  });
});
