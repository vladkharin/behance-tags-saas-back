import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const root = join(__dirname, '../..');
const name = '20261212000000_pending_project_handoff';
const checksum = (migration: string) =>
  createHash('sha256')
    .update(
      readFileSync(
        join(root, 'prisma/migrations', migration, 'migration.sql'),
        'utf8',
      ),
    )
    .digest('hex');

async function runMaintenance(mode: 'new' | 'replay' | 'prisma' | 'mismatch') {
  const statements: string[] = [];
  const inserts: unknown[][] = [];
  const existing = new Map(
    readdirSync(join(root, 'prisma/migrations'))
      .filter((item) => item !== 'migration_lock.toml' && item !== name)
      .map((item) => [item, checksum(item)]),
  );
  if (mode === 'replay') existing.set(name, checksum(name));
  if (mode === 'mismatch') existing.set(name, 'wrong-checksum');
  const tx = {
    $executeRaw: jest.fn((sql: TemplateStringsArray, ...values: unknown[]) => {
      if (sql.join('').includes('INSERT INTO')) inserts.push(values);
      return Promise.resolve(1);
    }),
    $executeRawUnsafe: jest.fn((sql: string) => {
      statements.push(sql);
      return Promise.resolve(0);
    }),
    $queryRaw: jest.fn((sql: TemplateStringsArray, ...values: unknown[]) => {
      const text = sql.join('');
      if (text.includes('to_regclass'))
        return Promise.resolve([{ present: true }]);
      if (text.includes('"_BeRankedMaintenanceMigration"'))
        return Promise.resolve(
          existing.has(String(values[0]))
            ? [{ checksum: existing.get(String(values[0])) }]
            : [],
        );
      if (text.includes('"_prisma_migrations"'))
        return Promise.resolve(
          mode === 'prisma' ? [{ checksum: checksum(name) }] : [],
        );
      throw new Error('Unexpected mocked ledger query');
    }),
  };
  let disconnected!: () => void;
  const complete = new Promise<void>((resolve) => {
    disconnected = resolve;
  });
  const prisma = {
    $transaction: (callback: (transaction: typeof tx) => Promise<void>) =>
      callback(tx),
    $disconnect: () => {
      disconnected();
      return Promise.resolve();
    },
  };
  const errors = jest.fn();
  const fakeProcess: { exitCode?: number } = {};
  runInNewContext(
    readFileSync(
      join(root, 'scripts/apply-maintenance-migrations.cjs'),
      'utf8',
    ),
    {
      require: (id: string): unknown => {
        if (id === '@prisma/client')
          return {
            PrismaClient: class {
              constructor() {
                return prisma;
              }
            },
          };
        if (id === 'node:fs') return { readFileSync };
        if (id === 'node:crypto') return { createHash };
        if (id === 'node:path') return { join };
        throw new Error('Unexpected mocked module');
      },
      __dirname: join(root, 'scripts'),
      console: { log: jest.fn(), error: errors },
      process: fakeProcess,
    },
  );
  await complete;
  return { statements, inserts, errors, fakeProcess };
}

describe('Signup draft additive maintenance migration', () => {
  it('explicit allowlist applies exactly its three nullable fields and records its SQL checksum', async () => {
    const result = await runMaintenance('new');
    expect(result.statements.slice(1)).toEqual([
      'ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "pendingProjectUrl" TEXT',
      'ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "pendingProjectDraftId" TEXT',
      'ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "pendingProjectExpiresAt" TIMESTAMP(3)',
    ]);
    expect(result.inserts).toEqual([[name, checksum(name)]]);
    expect(result.errors).not.toHaveBeenCalled();
  });

  it.each(['replay', 'prisma'] as const)(
    'does not replay applied SQL under %s ledger',
    async (mode) => {
      const result = await runMaintenance(mode);
      expect(result.statements).toHaveLength(1); // maintenance ledger CREATE only
      expect(result.inserts).toEqual(
        mode === 'prisma' ? [[name, checksum(name)]] : [],
      );
      expect(result.errors).not.toHaveBeenCalled();
    },
  );

  it('stops on changed SQL checksum rather than replaying or rewriting the ledger', async () => {
    const result = await runMaintenance('mismatch');
    expect(result.fakeProcess.exitCode).toBe(1);
    expect(result.statements).toHaveLength(1);
    expect(result.inserts).toEqual([]);
    expect(result.errors).toHaveBeenCalledWith(
      'Maintenance migration failed:',
      'Error',
    );
  });
});
