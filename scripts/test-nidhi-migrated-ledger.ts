import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, writeFileSync, rmSync, rmdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const baseline = '0c1a856961597d55fd136bc0b8cdef707f36ddd5';
const firstMigration = '20261203170000_nidhi_policy_governance';
const migrations = readdirSync('prisma/migrations', { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && /^\d{14}_nidhi_[a-z0-9_]+$/.test(entry.name) && entry.name >= firstMigration)
  .map((entry) => entry.name)
  .sort();
const schema = 'prisma/schema.prisma';
const require = createRequire(import.meta.url);

function syntheticDatabaseUrl(value: string | undefined | null) {
  const url = URL.parse(value ?? '');
  if (!url || url.protocol !== 'mysql:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      !/^\/nidhi_sandbox_[a-z0-9_]+$/.test(url.pathname) || process.env.NODE_ENV === 'production') {
    throw new Error('Nidhi migration tests require fresh loopback nidhi_sandbox_* MySQL databases.');
  }
  return url;
}

async function main() {
  const suite = process.argv[2] ?? 'test:e2e-nidhi-ledger';
  if (!['test:e2e-nidhi-ledger', 'test:e2e-nidhi-dev2', 'test:e2e-nidhi-browser', 'test:e2e-nidhi-provisioning', 'test:e2e-nidhi-wp15', 'test:e2e-nidhi-wp16', 'test:e2e-nidhi-wp17', 'test:e2e-nidhi-wp18', 'test:e2e-nidhi-wp19', 'test:e2e-nidhi-wp20', 'test:e2e-nidhi-wp21', 'test:e2e-nidhi-wp22', 'test:e2e-nidhi-wp23', 'test:e2e-nidhi-wp28', 'test:e2e-nidhi-wp29', 'test:e2e-nidhi-wp29-browser', 'test:e2e-nidhi-membership', 'test:e2e-nidhi-deposits', 'test:e2e-nidhi-deposits-browser', 'test:e2e-nidhi-phase1', 'test:e2e-nidhi-phase1-browser', 'test:e2e-nidhi-phase2', 'test:e2e-nidhi-phase2-browser', 'test:e2e-nidhi-phase3', 'test:e2e-nidhi-phase3-browser', 'test:e2e-nidhi-phase4', 'test:e2e-nidhi-loan-v2-full', 'test:e2e-nidhi-closure-browser', 'test:e2e-nidhi-phase4-browser', 'test:e2e-nidhi-phase4-delta63', 'test:e2e-nidhi-phase4-delta63-browser', 'test:e2e-nidhi-sandbox', 'test:e2e-nidhi-sandbox-browser', 'test:e2e-nidhi-phase5', 'test:e2e-nidhi-phase5-browser'].includes(suite)) {
    throw new Error('Use a registered Nidhi integration suite.');
  }
  if (migrations[0] !== firstMigration) throw new Error('The Nidhi governance migration is required.');
  const databaseUrl = suite === 'test:e2e-nidhi-provisioning'
    ? process.env.NIDHI_PROVISIONING_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-closure-browser'
    ? process.env.NIDHI_CLOSURE_BROWSER_TEST_DATABASE_URL ?? process.env.TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-phase5-browser'
    ? process.env.NIDHI_PHASE5_BROWSER_TEST_DATABASE_URL ?? process.env.NIDHI_BROWSER_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-phase5'
    ? process.env.NIDHI_PHASE5_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-phase4-browser' || suite === 'test:e2e-nidhi-phase4-delta63-browser' || suite === 'test:e2e-nidhi-sandbox-browser'
    ? process.env.NIDHI_PHASE4_BROWSER_TEST_DATABASE_URL ?? process.env.NIDHI_BROWSER_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-loan-v2-full'
    ? process.env.NIDHI_LOAN_V2_FULL_TEST_DATABASE_URL ?? process.env.NIDHI_PHASE4_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-phase4' || suite === 'test:e2e-nidhi-phase4-delta63' || suite === 'test:e2e-nidhi-sandbox'
    ? process.env.NIDHI_PHASE4_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-phase3-browser'
    ? process.env.NIDHI_PHASE3_BROWSER_TEST_DATABASE_URL ?? process.env.NIDHI_BROWSER_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-phase3'
    ? process.env.NIDHI_PHASE3_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-phase2-browser'
    ? process.env.NIDHI_PHASE2_BROWSER_TEST_DATABASE_URL ?? process.env.NIDHI_BROWSER_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-phase2'
    ? process.env.NIDHI_PHASE2_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-phase1-browser'
    ? process.env.NIDHI_PHASE1_BROWSER_TEST_DATABASE_URL ?? process.env.NIDHI_BROWSER_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-phase1'
    ? process.env.NIDHI_PHASE1_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-deposits-browser'
    ? process.env.NIDHI_DEPOSITS_BROWSER_TEST_DATABASE_URL ?? process.env.NIDHI_BROWSER_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-deposits'
    ? process.env.NIDHI_DEPOSITS_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-wp29-browser'
    ? process.env.NIDHI_WP29_BROWSER_TEST_DATABASE_URL ?? process.env.NIDHI_WP29_TEST_DATABASE_URL ?? process.env.NIDHI_BROWSER_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-wp29'
    ? process.env.NIDHI_WP29_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-wp28'
    ? process.env.NIDHI_WP28_TEST_DATABASE_URL ?? process.env.NIDHI_BROWSER_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-wp23'
    ? process.env.NIDHI_WP23_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-wp22'
    ? process.env.NIDHI_WP22_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-wp21'
    ? process.env.NIDHI_WP21_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-wp20'
    ? process.env.NIDHI_WP20_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-wp19'
    ? process.env.NIDHI_WP19_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-wp18'
    ? process.env.NIDHI_WP18_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-wp17'
    ? process.env.NIDHI_WP17_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-wp16'
    ? process.env.NIDHI_WP16_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-wp15'
    ? process.env.NIDHI_WP15_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-browser'
    ? process.env.NIDHI_BROWSER_TEST_DATABASE_URL ?? process.env.NIDHI_DEV2_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
    : suite === 'test:e2e-nidhi-dev2'
      ? process.env.NIDHI_DEV2_TEST_DATABASE_URL ?? process.env.NIDHI_LEDGER_TEST_DATABASE_URL
      : process.env.NIDHI_LEDGER_TEST_DATABASE_URL;
  const url = syntheticDatabaseUrl(databaseUrl);
  if (suite === 'test:e2e-nidhi-closure-browser' &&
      (!['localhost', '127.0.0.1'].includes(url.hostname) || !/^\/nidhi_sandbox_(?:e2e|test|ci)_[a-z0-9_]+$/i.test(url.pathname) ||
        process.env.NIDHI_PRODUCTION_FINANCIAL_EXECUTION === 'true')) {
    throw new Error('Closure browser tests require a disposable loopback Nidhi E2E database with production execution disabled.');
  }
  const databases = [url];
  if (suite === 'test:e2e-nidhi-provisioning') {
    const target = syntheticDatabaseUrl(process.env.NIDHI_PROVISIONING_TARGET_DATABASE_URL);
    if (url.pathname === target.pathname) throw new Error('The Developer registry and demo target require separate schemas.');
    databases.push(target);
  }
  if (!process.env.npm_execpath) throw new Error('Start the Nidhi integration gate from its npm script.');
  process.env.DATABASE_URL = url.href;
  const prismaCli = require.resolve('prisma');
  const runPrisma = (database: URL, ...args: string[]) => execFileSync(process.execPath, [prismaCli, ...args], {
    stdio: 'inherit', env: { ...process.env, DATABASE_URL: database.href },
  });
  // Generate before loading the client, which keeps its engine DLL open on Windows.
  if (process.env.NIDHI_SKIP_PRISMA_GENERATE !== '1') {
    runPrisma(url, 'generate', '--schema', schema);
  }
  const { PrismaClient } = await import('@prisma/client');
  for (const database of databases) {
    const prisma = new PrismaClient({ datasourceUrl: database.href });
    try {
      const [row] = await prisma.$queryRaw<{ count: bigint }[]>`
        SELECT COUNT(*) AS count FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()`;
      if (row?.count !== BigInt(0)) throw new Error('The Nidhi migration test requires an empty database schema.');
    } finally {
      await prisma.$disconnect();
    }
  }

  const priorSchema = execFileSync('git', ['show', `${baseline}:${schema}`], { encoding: 'utf8' });
  const folder = mkdtempSync(join(tmpdir(), 'nidhi-ledger-ci-'));
  const baselineSchema = join(folder, 'schema.prisma');
  const baselineSql = join(folder, 'baseline.sql');
  try {
    writeFileSync(baselineSchema, priorSchema, 'utf8');
    const ddl = execFileSync(process.execPath, [prismaCli, 'migrate', 'diff', '--from-empty',
      '--to-schema-datamodel', baselineSchema, '--script'], { encoding: 'utf8' });
    writeFileSync(baselineSql, ddl, 'utf8');
    for (const [index, database] of databases.entries()) {
      console.log(`Checking disposable schema ${index + 1} of ${databases.length}`);
      runPrisma(database, 'db', 'execute', '--schema', schema, '--file', baselineSql);
      for (const migration of migrations) {
        console.log(`Applying ${migration}`);
        const file = `prisma/migrations/${migration}/migration.sql`;
        // Use SQL migrations because schema push alone cannot install immutability triggers.
        runPrisma(database, 'db', 'execute', '--schema', schema, '--file', file);
      }
      runPrisma(database, 'migrate', 'diff', '--from-schema-datasource', schema, '--to-schema-datamodel', schema, '--exit-code');
    }
    runPrisma(url, 'validate', '--schema', schema);
    // Recovery and browser sessions share one disposable signing secret per suite.
    const authSecret = randomBytes(32).toString('hex');
    execFileSync(process.execPath, [process.env.npm_execpath, 'run', suite], {
      stdio: 'inherit',
      env: {
        ...process.env, NODE_ENV: 'test', DEPLOYMENT_EDITION: 'NIDHI_CORE', NIDHI_ENVIRONMENT: 'sandbox',
        NIDHI_TENANT_ID: 'synthetic-ledger-ci', NIDHI_ORIGIN: 'http://127.0.0.1:3000',
        AUTH_SECRET: authSecret, NEXTAUTH_SECRET: authSecret,
        ...(suite === 'test:e2e-nidhi-closure-browser' ? { TEST_DATABASE_URL: url.href } : {}),
      },
    });
  } finally {
    rmSync(baselineSql, { force: true });
    rmSync(baselineSchema, { force: true });
    rmdirSync(folder);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Nidhi migration test failed.');
  process.exitCode = 1;
});
