const { PrismaClient } = require('@prisma/client');
const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { join } = require('node:path');

// Existing installations predate Prisma's migration ledger. These additive
// repairs have their own ledger; historical baseline migrations are not replayed.
const repairs = [
  '20261206070000_payment_payer_email',
  '20261206071000_analysis_outcomes',
  '20261206072000_project_tag_active',
  '20261206210000_product_events',
  '20261207000000_auth_schema_baseline',
  '20261208000000_acquisition_attribution',
  '20261212000000_pending_project_handoff',
  '20261215000000_event_traffic_class',
  '20261216160000_workshop_versions',
  '20261221200000_project_observations',
  '20261221200100_independent_monitoring',
  '20261221200200_monitoring_ideas',
  '20261225180000_public_daily_counts',
];
const prisma = new PrismaClient();
async function apply() {
  await prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(612060700)`;
    await tx.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "_BeRankedMaintenanceMigration" (
      name TEXT PRIMARY KEY, checksum TEXT NOT NULL, "appliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
    const [ledger] = await tx.$queryRaw`SELECT to_regclass('_prisma_migrations') IS NOT NULL AS present`;
    for (const name of repairs) {
      const sql = readFileSync(join(__dirname, '..', 'prisma', 'migrations', name, 'migration.sql'), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const existing = await tx.$queryRaw`SELECT checksum FROM "_BeRankedMaintenanceMigration" WHERE name = ${name}`;
      if (existing.length) {
        if (existing[0].checksum !== checksum) throw new Error('Migration checksum changed');
        continue;
      }
      // Fresh installations use Prisma's ledger. Do not replay its completed DDL
      // or historical data repairs merely because the legacy ledger is absent.
      const appliedByPrisma = ledger.present
        ? await tx.$queryRaw`SELECT checksum FROM "_prisma_migrations" WHERE migration_name = ${name} AND finished_at IS NOT NULL AND rolled_back_at IS NULL`
        : [];
      if (appliedByPrisma.some(record => record.checksum !== checksum)) {
        throw new Error('Prisma migration checksum changed');
      }
      if (!appliedByPrisma.length) {
        for (const statement of sql.split(';').map(value => value.trim()).filter(Boolean)) {
          await tx.$executeRawUnsafe(statement);
        }
      }
      await tx.$executeRaw`INSERT INTO "_BeRankedMaintenanceMigration" (name, checksum) VALUES (${name}, ${checksum})`;
      console.log(`Applied maintenance migration: ${name}`);
    }
  }, { timeout: 60000 });
}
apply().catch(error => { console.error('Maintenance migration failed:', error.code || error.name); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
