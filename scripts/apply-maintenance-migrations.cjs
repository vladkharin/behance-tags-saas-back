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
];
const prisma = new PrismaClient();
async function apply() {
  await prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(612060700)`;
    await tx.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "_BeRankedMaintenanceMigration" (
      name TEXT PRIMARY KEY, checksum TEXT NOT NULL, "appliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
    for (const name of repairs) {
      const sql = readFileSync(join(__dirname, '..', 'prisma', 'migrations', name, 'migration.sql'), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const existing = await tx.$queryRaw`SELECT checksum FROM "_BeRankedMaintenanceMigration" WHERE name = ${name}`;
      if (existing.length) {
        if (existing[0].checksum !== checksum) throw new Error('Migration checksum changed');
        continue;
      }
      for (const statement of sql.split(';').map(value => value.trim()).filter(Boolean)) {
        await tx.$executeRawUnsafe(statement);
      }
      await tx.$executeRaw`INSERT INTO "_BeRankedMaintenanceMigration" (name, checksum) VALUES (${name}, ${checksum})`;
      console.log(`Applied maintenance migration: ${name}`);
    }
  }, { timeout: 60000 });
}
apply().catch(error => { console.error('Maintenance migration failed:', error.code || error.name); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
