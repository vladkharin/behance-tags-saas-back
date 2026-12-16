import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isUUID } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { activeUntil } from '../billings/workshop';
import { parseVersion } from './input';

const fields = {
  id: true,
  caseName: true,
  tool: true,
  content: true,
  createdAt: true,
} as const;
export const MAX_VERSIONS = 100;
@Injectable()
export class WorkshopService {
  constructor(private readonly db: PrismaService) {}

  private async execute<T>(
    owner: string,
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
    write = false,
  ): Promise<T> {
    if (!owner) throw new UnauthorizedException();
    try {
      return await this.db.$transaction(
        async (tx) => {
          if (write) {
            // A per-owner lock serializes the 100th save, retries, deletion,
            // purchases and revocation. Never accept an owner from the payload.
            const users = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM "User" WHERE id=${owner} AND "isEmailVerified"=TRUE FOR NO KEY UPDATE
          `;
            if (!users.length) throw new UnauthorizedException();
          }
          return fn(tx);
        },
        {
          isolationLevel: write
            ? Prisma.TransactionIsolationLevel.ReadCommitted
            : Prisma.TransactionIsolationLevel.RepeatableRead,
        },
      );
    } catch (error) {
      if (error instanceof HttpException) throw error;
      // Suppress Prisma messages, params and stack traces containing case text.
      throw new ServiceUnavailableException(
        'История временно недоступна. Повторите запрос.',
      );
    }
  }

  list(owner: string) {
    return this.execute(owner, async (tx) => ({
      activeUntil: (await activeUntil(tx, owner))?.toISOString() ?? null,
      versions: await tx.workshopVersion.findMany({
        where: { userId: owner },
        select: fields,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
    }));
  }

  async save(owner: string, raw: unknown) {
    const { requestId, ...data } = parseVersion(raw);
    return this.execute(
      owner,
      async (tx) => {
        if (!(await activeUntil(tx, owner)))
          throw new ForbiddenException(
            'Для сохранения нужна активная Мастерская.',
          );
        const previous = await tx.workshopRequest.findUnique({
          where: { userId_requestId: { userId: owner, requestId } },
          select: { version: { select: fields } },
        });
        if (previous) {
          const v = previous.version;
          if (!v) throw new ConflictException('Эта версия уже удалена.');
          if (
            v.tool !== data.tool ||
            v.caseName !== data.caseName ||
            v.content !== data.content
          )
            throw new ConflictException(
              'Запрос уже использован для другой версии.',
            );
          return v;
        }
        if (
          (await tx.workshopVersion.count({ where: { userId: owner } })) >=
          MAX_VERSIONS
        )
          throw new ConflictException(
            'В аккаунте 100 версий. Удалите ненужную версию.',
          );
        await tx.workshopRequest.create({ data: { userId: owner, requestId } });
        return tx.workshopVersion.create({
          data: { ...data, userId: owner, requestId },
          select: fields,
        });
      },
      true,
    );
  }

  async remove(owner: string, id: string) {
    if (!isUUID(id))
      throw new BadRequestException('Некорректный номер версии.');
    return this.execute(
      owner,
      async (tx) => {
        const result = await tx.workshopVersion.deleteMany({
          where: { id, userId: owner },
        });
        if (!result.count) throw new NotFoundException('Версия не найдена.');
        return { success: true };
      },
      true,
    );
  }
}
