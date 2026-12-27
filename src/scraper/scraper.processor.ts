import type { ConfirmedImport } from './import-quotes';
import type { PartialScan } from './scan-policy';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { scannerLimiter } from './behance-pause';
import { Job } from 'bullmq';
import { Logger } from '@nestjs/common';
import { ScraperService } from './scraper.service';
import {
  normalizeImportOptions,
  normalizeNativeSelection,
} from './native-selection';

export interface ImportProjectJobData {
  projectId: string;
  url: string;
  userId: string;
  tags?: string[];
  replaceNativeSelectionOnSuccess?: unknown;
  expectedNativeTags?: unknown;
}

export interface AnalyzeProjectJobData {
  projectId: string;
  tags?: string[];
  initiatedByUser?: boolean;
  nativeSelection?: unknown;
  partial?: PartialScan;
}

export type ScraperJobData =
  | ImportProjectJobData
  | AnalyzeProjectJobData
  | { owner: string; id: string }
  | { projectId: string; confirmed: ConfirmedImport };

@Processor('scraper-queue', { concurrency: 1, limiter: scannerLimiter })
export class ScraperProcessor extends WorkerHost {
  private readonly logger = new Logger(ScraperProcessor.name);

  constructor(private readonly scraperService: ScraperService) {
    super();
  }

  async process(job: Job<ScraperJobData, unknown, string>): Promise<unknown> {
    this.logger.log(`[Queue] Запуск задачи #${job.id} [${job.name}]`);

    switch (job.name) {
      case 'preview-import': {
        const { owner, id } = job.data as { owner: string; id: string };
        return this.scraperService.prepareImport(owner, id);
      }
      case 'confirmed-import': {
        const { projectId, confirmed } = job.data as {
          projectId: string;
          confirmed: ConfirmedImport;
        };
        if (
          !confirmed?.owner ||
          !confirmed.phrases?.length ||
          !Number.isSafeInteger(job.timestamp) ||
          job.timestamp <= 0
        )
          throw new Error('Invalid confirmation');
        return this.scraperService.analyzeProjectPositions(
          projectId,
          undefined,
          job.timestamp,
          true,
          undefined,
          undefined,
          confirmed,
        );
      }
      case 'import-project': {
        const data = job.data as ImportProjectJobData;
        const { projectId, url, userId, tags } = data;
        const options = normalizeImportOptions(
          data.replaceNativeSelectionOnSuccess === undefined &&
            data.expectedNativeTags === undefined
            ? undefined
            : {
                replaceNativeSelectionOnSuccess:
                  data.replaceNativeSelectionOnSuccess,
                ...(data.expectedNativeTags === undefined
                  ? {}
                  : { expectedNativeTags: data.expectedNativeTags }),
              },
        );
        if (
          options &&
          (!Number.isSafeInteger(job.timestamp) || job.timestamp <= 0)
        ) {
          throw new Error('Native selection requires a valid import timestamp');
        }
        return await this.scraperService.importCaseLogic(
          projectId,
          url,
          userId,
          tags,
          options,
          options ? job.timestamp : undefined,
        );
      }

      case 'analyze-project': {
        const data = job.data as AnalyzeProjectJobData;
        const { projectId, tags } = data;
        const nativeSelection =
          data.nativeSelection === undefined
            ? undefined
            : normalizeNativeSelection(data.nativeSelection);
        if (
          nativeSelection &&
          (!Number.isSafeInteger(job.timestamp) || job.timestamp <= 0)
        ) {
          throw new Error(
            'Native selection requires a valid analysis timestamp',
          );
        }
        if (data.partial !== undefined) {
          if (
            nativeSelection ||
            tags ||
            !data.initiatedByUser ||
            !data.partial?.owner ||
            !Number.isSafeInteger(job.timestamp) ||
            job.timestamp <= 0
          ) {
            throw new Error('Invalid partial scan job');
          }
          return this.scraperService.analyzeProjectPositions(
            projectId,
            undefined,
            job.timestamp,
            true,
            undefined,
            data.partial,
          );
        }
        return await this.scraperService.analyzeProjectPositions(
          projectId,
          tags,
          job.timestamp,
          data.initiatedByUser === true,
          nativeSelection,
        );
      }

      default:
        this.logger.warn(`Неизвестная задача: ${job.name}`);
    }
  }
}
