import { Test, TestingModule } from '@nestjs/testing';
import { ScraperService } from './scraper.service';
import { PrismaService } from '../prisma/prisma.service';
import { ConfigService } from '@nestjs/config';
import { BadRequestException, NotFoundException } from '@nestjs/common';

describe('ScraperService', () => {
  let service: ScraperService;
  let prisma: any;
  let scraperQueue: any;

  beforeEach(async () => {
    prisma = {
      project: {
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findMany: jest.fn(),
        delete: jest.fn(),
        update: jest.fn(),
      },
      tag: {
        findUnique: jest.fn(),
      },
      projectTag: {
        findMany: jest.fn(),
        deleteMany: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      tagPositionHistory: {
        findMany: jest.fn(),
      },
      user: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn(),
      },
    };

    scraperQueue = {
      add: jest.fn().mockResolvedValue({ id: 'job-1' }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ScraperService,
        { provide: PrismaService, useValue: prisma },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn(),
          },
        },
        {
          provide: 'BullQueue_scraper-queue',
          useValue: scraperQueue,
        },
      ],
    }).compile();

    service = module.get<ScraperService>(ScraperService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getDemoProject', () => {
    it('should return the static showcase demo project with top ranks and tags', async () => {
      const demo = await service.getDemoProject();
      expect(demo).toBeDefined();
      expect(demo.id).toBe('demo-showcase-project');
      expect(demo.views).toBeGreaterThan(40000);
      expect(demo.title).toContain('LOOP');
    });
  });

  describe('getSingleProjectAnalytics (Demo Mode)', () => {
    it('should return showcase tags matrix and analytics payload for demo ID', async () => {
      const result = await service.getSingleProjectAnalytics('demo-showcase-project', 'any-user');
      expect(result).toBeDefined();
      expect(result.activeProject.id).toBe('demo-showcase-project');
      expect(result.tagsMatrix.length).toBeGreaterThanOrEqual(15);
      expect(result.suggestedTags.length).toBeGreaterThanOrEqual(20);
    });
  });

  describe('getProjectAnalyticsHistory (Demo Mode)', () => {
    it('should return history timeline data for demo project', async () => {
      const result = await service.getProjectAnalyticsHistory('demo-showcase-project', 'any-user');
      expect(result).toBeDefined();
      expect(result.success).toBe(true);
      expect(result.analytics['motion design']).toBeDefined();
      expect(result.analytics['motion design'].length).toBe(14);
    });
  });

  describe('deleteProject', () => {
    it('throws NotFoundException if project not found or not owned by user', async () => {
      prisma.project.findFirst.mockResolvedValue(null);

      await expect(service.deleteProject('p-1', 'u-1')).rejects.toThrow(NotFoundException);
    });

    it('throws BadRequestException for FREE plan user if created < 7 days ago', async () => {
      prisma.project.findFirst.mockResolvedValue({
        id: 'p-1',
        userId: 'u-1',
        createdAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000), // 2 days ago
        user: { plan: 'FREE' },
      });

      await expect(service.deleteProject('p-1', 'u-1')).rejects.toThrow(BadRequestException);
    });

    it('allows deleting for FREE plan user if created >= 7 days ago', async () => {
      prisma.project.findFirst.mockResolvedValue({
        id: 'p-1',
        userId: 'u-1',
        createdAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000), // 8 days ago
        user: { plan: 'FREE' },
      });
      prisma.project.delete.mockResolvedValue({ id: 'p-1' });

      const res = await service.deleteProject('p-1', 'u-1');
      expect(res.id).toBe('p-1');
      expect(prisma.project.delete).toHaveBeenCalledWith({ where: { id: 'p-1' } });
    });

    it('allows immediate deleting for PRO_STREAM user without time restriction', async () => {
      prisma.project.findFirst.mockResolvedValue({
        id: 'p-2',
        userId: 'u-pro',
        createdAt: new Date(), // just created
        user: { plan: 'PRO_STREAM' },
      });
      prisma.project.delete.mockResolvedValue({ id: 'p-2' });

      const res = await service.deleteProject('p-2', 'u-pro');
      expect(res.id).toBe('p-2');
    });
  });

  describe('removeTagFromProject', () => {
    it('throws NotFoundException if project not found', async () => {
      prisma.project.findFirst.mockResolvedValue(null);

      await expect(service.removeTagFromProject('p-1', 'u-1', 'tag1')).rejects.toThrow(NotFoundException);
    });

    it('throws NotFoundException if tag not found in system', async () => {
      prisma.project.findFirst.mockResolvedValue({ id: 'p-1' });
      prisma.tag.findUnique.mockResolvedValue(null);

      await expect(service.removeTagFromProject('p-1', 'u-1', 'tag1')).rejects.toThrow(NotFoundException);
    });

    it('removes projectTag connection successfully', async () => {
      prisma.project.findFirst.mockResolvedValue({ id: 'p-1' });
      prisma.tag.findUnique.mockResolvedValue({ id: 't-1', name: 'branding' });
      prisma.projectTag.updateMany.mockResolvedValue({ count: 1 });

      const res = await service.removeTagFromProject('p-1', 'u-1', 'branding');
      expect(res.success).toBe(true);
      expect(prisma.projectTag.updateMany).toHaveBeenCalledWith({
        data: { isActive: false, onChart: false },
        where: { projectId: 'p-1', tagId: 't-1' },
      });
    });
  });

  describe('toggleTagOnChart & toggleAllTagsOnChart', () => {
    it('toggles single tag on chart successfully', async () => {
      prisma.project.findFirst.mockResolvedValue({ id: 'p-1' });
      prisma.tag.findUnique.mockResolvedValue({ id: 't-1' });
      prisma.projectTag.update.mockResolvedValue({ onChart: true });

      const res = await service.toggleTagOnChart('p-1', 'u-1', 'design', true);
      expect(prisma.projectTag.update).toHaveBeenCalled();
      expect(res).toBeDefined();
    });

    it('toggles all tags on chart successfully', async () => {
      prisma.project.findFirst.mockResolvedValue({ id: 'p-1' });
      prisma.projectTag.updateMany.mockResolvedValue({ count: 10 });

      const res = await service.toggleAllTagsOnChart('p-1', 'u-1', false);
      expect(res.count).toBe(10);
      expect(prisma.projectTag.updateMany).toHaveBeenCalledWith({
        where: { projectId: 'p-1' },
        data: { onChart: false },
      });
    });
  });

  describe('toggleSchedule', () => {
    it('toggles auto update schedule for project', async () => {
      prisma.project.findFirst.mockResolvedValue({ id: 'p-1' });
      prisma.project.update.mockResolvedValue({ id: 'p-1', isScheduled: true });

      const res = await service.toggleSchedule('p-1', 'u-1', true);
      expect(res.isScheduled).toBe(true);
      expect(prisma.project.update).toHaveBeenCalledWith({
        where: { id: 'p-1' },
        data: { isScheduled: true },
      });
    });
  });

  describe('getDashboardSummary', () => {
    it('calculates aggregate metrics, ranking distribution, and top tags', async () => {
      prisma.project.findMany.mockResolvedValue([
        {
          id: 'p-1',
          title: 'Case 1',
          views: 1200,
          appreciations: 150,
          comments: 20,
          tags: [
            { tag: { name: 'art' }, currentRank: 5 },
            { tag: { name: '3d' }, currentRank: 45 },
            { tag: { name: 'vector' }, currentRank: null },
          ],
        },
      ]);
      prisma.user.findUnique.mockResolvedValue({
        id: 'u-1',
        email: 'user@test.com',
        plan: 'DAILY_FRESH',
      });

      const summary = await service.getDashboardSummary('u-1');

      expect(summary.totalProjects).toBe(1);
      expect(summary.totalViews).toBe(1200);
      expect(summary.totalAppreciations).toBe(150);
      expect(summary.rankDistribution.top10).toBe(1);
      expect(summary.rankDistribution.top50).toBe(2);
      expect(summary.rankDistribution.unranked).toBe(1);
      expect(summary.averageRank).toBe(25); // (5 + 45) / 2
      expect(summary.bestRank).toBe(5);
      expect(summary.bestPerformingTags[0].tag).toBe('art');
    });
  });

  describe('getProjectsOverview', () => {
    it('returns projects overview with computed stats', async () => {
      prisma.project.findMany.mockResolvedValue([
        {
          id: 'p-1',
          behanceId: '123',
          title: 'Overview Case',
          tags: [
            { tag: { name: 'ui' }, currentRank: 3 },
            { tag: { name: 'ux' }, currentRank: 12 },
          ],
        },
      ]);

      const overview = await service.getProjectsOverview('u-1');

      expect(overview.length).toBe(1);
      expect(overview[0].top10Count).toBe(1);
      expect(overview[0].top50Count).toBe(2);
      expect(overview[0].bestRank).toBe(3);
      expect(overview[0].averageRank).toBe(7.5);
    });
  });

  describe('handleScheduledAnalysis (Cron)', () => {
    it('queues analysis for scheduled projects with positive tag balance', async () => {
      const mockProj = {
        id: 'p-scheduled-1',
        user: { tagBalance: 50, plan: 'PRO_STREAM' },
        tags: [{ tag: { name: 'design' } }],
      };
      prisma.project.findMany.mockResolvedValue([mockProj]);
      prisma.project.findFirst.mockResolvedValue(mockProj);
      prisma.project.update.mockResolvedValue({});

      await service.handleScheduledAnalysis();

      expect(scraperQueue.add).toHaveBeenCalled();
      expect(prisma.project.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        data: { analysisStatus: 'PENDING', analysisError: null, lastAnalysisAttemptAt: expect.any(Date) },
      }));
      expect(prisma.project.update).not.toHaveBeenCalled();
    });
  });
});
