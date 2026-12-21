import { Test, TestingModule } from '@nestjs/testing';
import { ScraperService } from './scraper.service';
import { PrismaService } from '../prisma/prisma.service';
import { ConfigService } from '@nestjs/config';
import { BadRequestException } from '@nestjs/common';
import { Plan, Prisma } from '@prisma/client';

describe('Project Limits & Plan Constraints', () => {
  let service: ScraperService;
  let prisma: any;
  let queue: any;
  const findProject = jest.fn();
  const updateProjects = jest.fn();
  const enqueue = jest.fn();

  beforeEach(async () => {
    prisma = { productEvent: { createMany: jest.fn() },
      project: {
        findUnique: findProject.mockReset(),
        count: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: updateProjects.mockReset(),
      },
      user: {
        findUnique: jest.fn(),
      },
    };

    prisma.$queryRaw = jest.fn();
    prisma.$transaction = jest.fn(callback => callback(prisma));

    queue = {
      add: enqueue.mockReset().mockResolvedValue({ id: 'job-1' }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ScraperService,
        { provide: PrismaService, useValue: prisma },
        {
          provide: ConfigService,
          useValue: { get: jest.fn() },
        },
        {
          provide: 'BullQueue_scraper-queue',
          useValue: queue,
        },
      ],
    }).compile();

    service = module.get<ScraperService>(ScraperService);
  });

  describe('queueImportCase limit enforcement', () => {
    it('throws BadRequestException when a FREE user tries to add a 2nd project', async () => {
      prisma.project.findUnique.mockResolvedValue(null);
      prisma.user.findUnique.mockResolvedValue({ id: 'user-free', plan: Plan.FREE });
      prisma.project.count.mockResolvedValue(1);

      await expect(
        service.queueImportCase(
          'https://www.behance.net/gallery/999999/New-Project',
          'user-free',
        ),
      ).rejects.toThrow(BadRequestException);

      expect(prisma.project.create).not.toHaveBeenCalled();
    });

    it('allows a FREE user to add their 1st project', async () => {
      prisma.project.findUnique.mockResolvedValue(null);
      prisma.user.findUnique.mockResolvedValue({ id: 'user-free', plan: Plan.FREE });
      prisma.project.count.mockResolvedValue(0);
      prisma.project.create.mockResolvedValue({ id: 'proj-1', url: 'https://behance.net/gallery/1/Test' });

      const result = await service.queueImportCase(
        'https://www.behance.net/gallery/1/Test',
        'user-free',
      );

      expect(result).toBeDefined();
      expect(prisma.project.create).toHaveBeenCalled();
      expect(queue.add).toHaveBeenCalled();
    });

    it('throws BadRequestException when a DAILY_FRESH user exceeds 3 projects limit', async () => {
      prisma.project.findUnique.mockResolvedValue(null);
      prisma.user.findUnique.mockResolvedValue({ id: 'user-daily', plan: Plan.DAILY_FRESH });
      prisma.project.count.mockResolvedValue(3);

      await expect(
        service.queueImportCase(
          'https://www.behance.net/gallery/444444/Fourth-Project',
          'user-daily',
        ),
      ).rejects.toThrow(/Лимит проектов \(3\)/);
    });

    it('allows a PRO_STREAM user to add up to 10 projects', async () => {
      prisma.project.findUnique.mockResolvedValue(null);
      prisma.user.findUnique.mockResolvedValue({ id: 'user-pro', plan: Plan.PRO_STREAM });
      prisma.project.count.mockResolvedValue(9);
      prisma.project.create.mockResolvedValue({ id: 'proj-10' });

      const result = await service.queueImportCase(
        'https://www.behance.net/gallery/101010/Tenth-Project',
        'user-pro',
      );

      expect(result).toBeDefined();
      expect(queue.add).toHaveBeenCalled();
    });

    it('rejects free-plan custom tags before creating or queueing a project', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'user-free', plan: Plan.FREE });
      await expect(service.queueImportCase('https://www.behance.net/gallery/9999/Case', 'user-free', ['custom tag']))
        .rejects.toThrow('Кастомные теги');
      expect(prisma.project.create).not.toHaveBeenCalled();
      expect(queue.add).not.toHaveBeenCalled();
    });

    it('reports a concurrent unique-ID import conflict without changing ownership', async () => {
      prisma.$transaction.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('Duplicate ID', { code: 'P2002', clientVersion: 'test' }));
      await expect(service.queueImportCase('https://www.behance.net/gallery/9999/Case', 'user-free'))
        .rejects.toMatchObject({ status: 409 });
      expect(queue.add).not.toHaveBeenCalled();
    });

    it('fails closed if a scoped lookup returns a foreign record', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'my-user', plan: Plan.FREE });
      findProject.mockResolvedValue({
        id: 'proj-existing',
        userId: 'other-user',
        behanceId: '12345',
      });

      await expect(
        service.queueImportCase(
          'https://www.behance.net/gallery/12345/Stolen-Project',
          'my-user',
        ),
      ).rejects.toThrow(/Проект не найден/);
      expect(findProject).toHaveBeenCalledWith({
        where: { userId_behanceId: { userId: 'my-user', behanceId: '12345' } },
      });
      expect(enqueue).not.toHaveBeenCalled();
    });

    it('can only change the label in the signed-in account', async () => {
      updateProjects
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValueOnce({ count: 1 });
      await expect(service.setProjectLabel('p', 'other', true)).rejects.toThrow(
        /Проект не найден/,
      );
      await expect(
        service.setProjectLabel('p', 'owner', true),
      ).resolves.toEqual({ id: 'p', isCompetitor: true });
      expect(updateProjects).toHaveBeenLastCalledWith({
        where: { id: 'p', userId: 'owner' },
        data: { isCompetitor: true },
      });
    });
  });
});
