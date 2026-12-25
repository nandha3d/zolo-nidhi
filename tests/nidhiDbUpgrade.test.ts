import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assertAllowedUpgradeDatabaseUrl,
  computeSqlChecksum,
  detectDestructiveDdl,
  discoverNidhiMigrations,
  extractTriggerNames,
  planMigrationUpgrade,
} from '../scripts/upgrade-nidhi-db';

test('WP4: migration discovery returns sorted Nidhi migrations with stable CRLF-normalized checksums', () => {
  const discovered = discoverNidhiMigrations('prisma/migrations');
  assert.ok(discovered.length >= 10);
  assert.equal(discovered[0].name, '20261203170000_nidhi_policy_governance');
  for (let i = 1; i < discovered.length; i += 1) {
    assert.ok(discovered[i - 1].name < discovered[i].name);
  }
  assert.equal(computeSqlChecksum('SELECT 1;\r\nSELECT 2;\r\n'), computeSqlChecksum('SELECT 1;\nSELECT 2;\n'));
  assert.deepEqual(extractTriggerNames('CREATE TRIGGER `trg_guard_a` BEFORE UPDATE ON foo FOR EACH ROW BEGIN END;'), ['trg_guard_a']);
  assert.equal(detectDestructiveDdl('ALTER TABLE foo ADD COLUMN bar INT NULL;'), false);
  assert.equal(detectDestructiveDdl('-- DROP TABLE foo\nALTER TABLE foo ADD COLUMN bar INT NULL;'), false);
  assert.equal(detectDestructiveDdl('DROP TABLE foo;'), true);
});

test('WP4: upgrade database URL guard blocks production and non-allowlisted databases', () => {
  assert.doesNotThrow(() => assertAllowedUpgradeDatabaseUrl('mysql://root:root@127.0.0.1:3306/nidhi_sandbox_rehearsal'));
  assert.throws(() => assertAllowedUpgradeDatabaseUrl('mysql://u:p@127.0.0.1:3306/nidhi_prod_main'), /PRODUCTION_DB_FORBIDDEN/);
  assert.throws(() => assertAllowedUpgradeDatabaseUrl('mysql://u:p@db.remote.internal:3306/nidhi_sandbox_test'), /NOT_ALLOWLISTED_SANDBOX/);
  assert.throws(() => assertAllowedUpgradeDatabaseUrl('mysql://u:p@127.0.0.1:3306/other_app_db'), /NOT_ALLOWLISTED_SANDBOX/);
  assert.throws(() => assertAllowedUpgradeDatabaseUrl('postgres://u:p@127.0.0.1:5432/nidhi_sandbox_test'), /PROTOCOL_INVALID/);
});

test('WP4: upgrade planner supports no-op replay and fails closed on checksum mismatch or partial failure', () => {
  const discovered = discoverNidhiMigrations('prisma/migrations');
  const firstTwo = discovered.slice(0, 2);

  const partialPlan = planMigrationUpgrade(discovered, firstTwo.map((m) => ({
    migrationName: m.name, checksumSha256: m.checksumSha256, status: 'APPLIED',
  })));
  assert.equal(partialPlan.appliedCount, 2);
  assert.equal(partialPlan.pending.length, discovered.length - 2);
  assert.equal(partialPlan.skippedNoOp, false);

  const noOpPlan = planMigrationUpgrade(discovered, discovered.map((m) => ({
    migrationName: m.name, checksumSha256: m.checksumSha256, status: 'APPLIED',
  })));
  assert.equal(noOpPlan.pending.length, 0);
  assert.equal(noOpPlan.skippedNoOp, true);

  assert.throws(
    () => planMigrationUpgrade(discovered, [{
      migrationName: discovered[0].name, checksumSha256: '0'.repeat(64), status: 'APPLIED',
    }]),
    /NIDHI_UPGRADE_CHECKSUM_MISMATCH/,
  );

  assert.throws(
    () => planMigrationUpgrade(discovered, [{
      migrationName: discovered[0].name, checksumSha256: discovered[0].checksumSha256, status: 'FAILED', failureReason: 'boom',
    }]),
    /NIDHI_UPGRADE_PARTIAL_FAILURE_REQUIRES_RECOVERY/,
  );

  assert.throws(
    () => planMigrationUpgrade(discovered, [{
      migrationName: discovered[0].name, checksumSha256: discovered[0].checksumSha256, status: 'PENDING',
    }]),
    /NIDHI_UPGRADE_PARTIAL_FAILURE_REQUIRES_RECOVERY/,
  );
});
