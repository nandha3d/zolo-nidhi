import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

export const FIRST_NIDHI_MIGRATION = '20261203170000_nidhi_policy_governance';
export const SCHEMA_PATH = 'prisma/schema.prisma';
export const UPGRADE_LOCK_NAME = 'nidhi_schema_upgrade_lock';
const MIGRATION_DIR_PATTERN = /^\d{14}_nidhi_[a-z0-9_]+$/;
const SANDBOX_DB_PATH_PATTERN = /^\/nidhi_sandbox_[a-z0-9_]+$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export type DiscoveredMigration = {
  name: string;
  sqlPath: string;
  checksumSha256: string;
  triggerNames: string[];
  hasDestructiveDdl: boolean;
};

export type AppliedMigrationRecord = {
  migrationName: string;
  checksumSha256: string;
  status: 'PENDING' | 'APPLIED' | 'FAILED';
  failureReason?: string | null;
};

export type UpgradePlan = {
  baselineCount: number;
  appliedCount: number;
  pending: DiscoveredMigration[];
  skippedNoOp: boolean;
  warnings: string[];
};

export function extractTriggerNames(sql: string): string[] {
  const names: string[] = [];
  const pattern = /CREATE\s+(?:DEFINER\s*=\s*\S+\s+)?TRIGGER\s+`?([a-zA-Z0-9_]+)`?/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(sql)) !== null) {
    names.push(match[1]);
  }
  return names;
}

export function detectDestructiveDdl(sql: string): boolean {
  const stripped = sql
    .replace(/--.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  return /\b(DROP\s+TABLE|TRUNCATE\s+TABLE|DROP\s+DATABASE|DELETE\s+FROM)\b/i.test(stripped);
}

export function computeSqlChecksum(sql: string): string {
  // Normalize CRLF -> LF so checksums match identically across Windows and Linux.
  return createHash('sha256').update(sql.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
}

export function discoverNidhiMigrations(migrationsRoot = 'prisma/migrations'): DiscoveredMigration[] {
  if (!existsSync(migrationsRoot)) {
    throw new Error(`NIDHI_MIGRATIONS_DIR_MISSING:${migrationsRoot}`);
  }
  const names = readdirSync(migrationsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && MIGRATION_DIR_PATTERN.test(entry.name) && entry.name >= FIRST_NIDHI_MIGRATION)
    .map((entry) => entry.name)
    .sort();
  if (names.length === 0 || names[0] !== FIRST_NIDHI_MIGRATION) {
    throw new Error('NIDHI_GOVERNANCE_MIGRATION_MISSING');
  }
  return names.map((name) => {
    const sqlPath = join(migrationsRoot, name, 'migration.sql');
    if (!existsSync(sqlPath)) {
      throw new Error(`NIDHI_MIGRATION_SQL_MISSING:${name}`);
    }
    const sql = readFileSync(sqlPath, 'utf8');
    return {
      name,
      sqlPath,
      checksumSha256: computeSqlChecksum(sql),
      triggerNames: extractTriggerNames(sql),
      hasDestructiveDdl: detectDestructiveDdl(sql),
    };
  });
}

export function assertAllowedUpgradeDatabaseUrl(databaseUrl: string, allowNonProdOverride = false): URL {
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error('NIDHI_UPGRADE_DB_URL_INVALID');
  }
  if (parsed.protocol !== 'mysql:') {
    throw new Error('NIDHI_UPGRADE_DB_PROTOCOL_INVALID');
  }
  if (/nidhi_prod|production_db|prod\.rds\.|live_nidhi/i.test(databaseUrl)) {
    throw new Error('NIDHI_UPGRADE_PRODUCTION_DB_FORBIDDEN');
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase()) || !SANDBOX_DB_PATH_PATTERN.test(parsed.pathname)) {
    if (!allowNonProdOverride) {
      throw new Error('NIDHI_UPGRADE_DB_NOT_ALLOWLISTED_SANDBOX');
    }
  }
  return parsed;
}

export function planMigrationUpgrade(
  discovered: readonly DiscoveredMigration[],
  applied: readonly AppliedMigrationRecord[],
): UpgradePlan {
  const warnings: string[] = [
    'MySQL DDL statements may implicitly commit; failed steps cannot auto-rollback and require verified restore or forward-fix.',
  ];
  const appliedMap = new Map<string, AppliedMigrationRecord>();
  for (const row of applied) {
    if (row.status === 'FAILED' || row.status === 'PENDING') {
      throw new Error(`NIDHI_UPGRADE_PARTIAL_FAILURE_REQUIRES_RECOVERY:${row.migrationName}:${row.status}`);
    }
    appliedMap.set(row.migrationName, row);
  }
  const discoveredByName = new Map(discovered.map((m) => [m.name, m]));
  for (const row of applied) {
    const local = discoveredByName.get(row.migrationName);
    if (!local) {
      throw new Error(`NIDHI_UPGRADE_UNKNOWN_APPLIED_MIGRATION:${row.migrationName}`);
    }
    if (local.checksumSha256 !== row.checksumSha256) {
      throw new Error(`NIDHI_UPGRADE_CHECKSUM_MISMATCH:${row.migrationName}`);
    }
  }
  const pending = discovered.filter((m) => !appliedMap.has(m.name));
  for (const mig of pending) {
    if (mig.hasDestructiveDdl) {
      warnings.push(`DESTRUCTIVE_DDL_DETECTED:${mig.name}`);
    }
  }
  return {
    baselineCount: discovered.length,
    appliedCount: appliedMap.size,
    pending,
    skippedNoOp: pending.length === 0,
    warnings,
  };
}

function parseCliArgs(argv: string[]) {
  let mode: 'dry-run' | 'apply' = 'dry-run';
  let confirmBackup: string | null = null;
  let adoptBaselineThrough: string | null = null;
  let allowNonProdOverride = false;
  for (const arg of argv) {
    if (arg === '--mode=apply') mode = 'apply';
    else if (arg === '--mode=dry-run') mode = 'dry-run';
    else if (arg.startsWith('--confirm-backup=')) confirmBackup = arg.slice('--confirm-backup='.length).trim();
    else if (arg.startsWith('--adopt-baseline-through=')) adoptBaselineThrough = arg.slice('--adopt-baseline-through='.length).trim();
    else if (arg === '--allow-nonprod-upgrade') allowNonProdOverride = true;
  }
  return { mode, confirmBackup, adoptBaselineThrough, allowNonProdOverride };
}

async function runCli() {
  const args = parseCliArgs(process.argv.slice(2));
  const databaseUrl = process.env.DATABASE_URL?.trim() ?? '';
  if (!databaseUrl) throw new Error('DATABASE_URL_REQUIRED');
  const parsedUrl = assertAllowedUpgradeDatabaseUrl(databaseUrl, args.allowNonProdOverride);
  const discovered = discoverNidhiMigrations();

  if (args.mode === 'apply' && !args.confirmBackup) {
    throw new Error('NIDHI_UPGRADE_BACKUP_CONFIRMATION_REQUIRED');
  }

  const require = createRequire(import.meta.url);
  const prismaCli = require.resolve('prisma/build/index.js');
  const { default: prisma } = await import('../lib/db');

  let lockHeld = false;
  try {
    const [tableRow] = await prisma.$queryRaw<{ count: bigint }[]>`
      SELECT COUNT(*) AS count FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()`;
    const tableCount = Number(tableRow?.count ?? 0);
    if (tableCount === 0) {
      throw new Error('NIDHI_UPGRADE_EMPTY_SCHEMA_USE_PROVISION');
    }

    const [manifestRow] = await prisma.$queryRaw<{ count: bigint }[]>`
      SELECT COUNT(*) AS count FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '_nidhi_schema_migrations'`;
    const manifestExists = Number(manifestRow?.count ?? 0) > 0;

    let applied: AppliedMigrationRecord[] = [];
    if (manifestExists) {
      const rows = await prisma.$queryRaw<Array<{
        migration_name: string;
        checksum_sha256: string;
        status: 'PENDING' | 'APPLIED' | 'FAILED';
        failure_reason: string | null;
      }>>`
        SELECT migration_name, checksum_sha256, status, failure_reason
        FROM _nidhi_schema_migrations
        ORDER BY migration_name ASC`;
      applied = rows.map((r) => ({
        migrationName: r.migration_name,
        checksumSha256: r.checksum_sha256,
        status: r.status,
        failureReason: r.failure_reason,
      }));
    }

    const plan = planMigrationUpgrade(discovered, applied);
    console.log(JSON.stringify({
      mode: args.mode,
      schema: parsedUrl.pathname.slice(1),
      tableCount,
      manifestExists,
      baselineCount: plan.baselineCount,
      appliedCount: plan.appliedCount,
      pendingCount: plan.pending.length,
      pending: plan.pending.map((m) => ({
        name: m.name,
        checksumSha256: m.checksumSha256,
        triggerCount: m.triggerNames.length,
        hasDestructiveDdl: m.hasDestructiveDdl,
      })),
      warnings: plan.warnings,
    }, null, 2));

    if (args.mode === 'dry-run') {
      return;
    }

    const [lockRow] = await prisma.$queryRaw<{ acquired: number | null }[]>`
      SELECT GET_LOCK(${UPGRADE_LOCK_NAME}, 0) AS acquired`;
    if (Number(lockRow?.acquired ?? 0) !== 1) {
      throw new Error('NIDHI_UPGRADE_LOCK_BUSY');
    }
    lockHeld = true;

    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS _nidhi_schema_migrations (
        migration_name VARCHAR(191) NOT NULL PRIMARY KEY,
        checksum_sha256 CHAR(64) NOT NULL,
        status VARCHAR(16) NOT NULL,
        verified_triggers INT NOT NULL DEFAULT 0,
        backup_ref VARCHAR(191) NULL,
        failure_reason TEXT NULL,
        started_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        completed_at DATETIME(3) NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    if (!manifestExists && args.adoptBaselineThrough) {
      const toAdopt = discovered.filter((m) => m.name <= args.adoptBaselineThrough!);
      for (const mig of toAdopt) {
        await prisma.$executeRaw`
          INSERT INTO _nidhi_schema_migrations (migration_name, checksum_sha256, status, verified_triggers, backup_ref, completed_at)
          VALUES (${mig.name}, ${mig.checksumSha256}, 'APPLIED', ${mig.triggerNames.length}, ${args.confirmBackup}, CURRENT_TIMESTAMP(3))`;
      }
      const refreshed = await prisma.$queryRaw<Array<{ migration_name: string; checksum_sha256: string; status: 'APPLIED' }>>`
        SELECT migration_name, checksum_sha256, status FROM _nidhi_schema_migrations ORDER BY migration_name ASC`;
      const refreshedPlan = planMigrationUpgrade(
        discovered,
        refreshed.map((r) => ({ migrationName: r.migration_name, checksumSha256: r.checksum_sha256, status: r.status })),
      );
      plan.pending = refreshedPlan.pending;
    }

    for (const mig of plan.pending) {
      await prisma.$executeRaw`
        INSERT INTO _nidhi_schema_migrations (migration_name, checksum_sha256, status, backup_ref)
        VALUES (${mig.name}, ${mig.checksumSha256}, 'PENDING', ${args.confirmBackup})`;
      try {
        execFileSync(process.execPath, [prismaCli, 'db', 'execute', '--schema', SCHEMA_PATH, '--file', mig.sqlPath], {
          stdio: 'inherit',
          env: process.env,
        });
        for (const triggerName of mig.triggerNames) {
          const [tRow] = await prisma.$queryRaw<{ count: bigint }[]>`
            SELECT COUNT(*) AS count FROM information_schema.TRIGGERS
            WHERE TRIGGER_SCHEMA = DATABASE() AND TRIGGER_NAME = ${triggerName}`;
          if (Number(tRow?.count ?? 0) !== 1) {
            throw new Error(`NIDHI_UPGRADE_TRIGGER_MISSING:${mig.name}:${triggerName}`);
          }
        }
        await prisma.$executeRaw`
          UPDATE _nidhi_schema_migrations
          SET status = 'APPLIED', verified_triggers = ${mig.triggerNames.length}, completed_at = CURRENT_TIMESTAMP(3)
          WHERE migration_name = ${mig.name}`;
      } catch (error) {
        const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
        await prisma.$executeRaw`
          UPDATE _nidhi_schema_migrations
          SET status = 'FAILED', failure_reason = ${message}
          WHERE migration_name = ${mig.name}`;
        throw error;
      }
    }

    execFileSync(process.execPath, [prismaCli, 'migrate', 'diff', '--from-schema-datasource', SCHEMA_PATH, '--to-schema-datamodel', SCHEMA_PATH, '--exit-code'], {
      stdio: 'inherit',
      env: process.env,
    });
    execFileSync(process.execPath, [prismaCli, 'validate', '--schema', SCHEMA_PATH], {
      stdio: 'inherit',
      env: process.env,
    });
  } finally {
    if (lockHeld) {
      await prisma.$queryRaw`SELECT RELEASE_LOCK(${UPGRADE_LOCK_NAME})`.catch(() => undefined);
    }
    await prisma.$disconnect();
  }
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('upgrade-nidhi-db.ts')) {
  runCli().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
