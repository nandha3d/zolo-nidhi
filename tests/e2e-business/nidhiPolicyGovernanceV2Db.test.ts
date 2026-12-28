import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import mysql from 'mysql2/promise';
import { PrismaClient } from '@prisma/client';

/**
 * End-to-end DB + MySQL trigger integration test for Zolo-Nidhi V2 Policy Governance,
 * Role-Based Authorization, and Statutory Overrides (NIDHI-52).
 *
 * Runs strictly against an isolated disposable loopback schema (`nidhi_sandbox_gov_verify_*`)
 * created and dropped inside this test, so `nidhi_sandbox_local` and `loantrack` stay untouched.
 */
test('NIDHI-52 DB & trigger lifecycle: RBAC, segregation, triggers, cross-tenant isolation, ops policies', async () => {
  const suffix = randomBytes(4).toString('hex');
  const tmpDb = `nidhi_sandbox_gov_verify_${suffix}`;
  const adminUrl = 'mysql://root@127.0.0.1:3307/nidhi_sandbox_local';
  const tmpUrl = `mysql://root@127.0.0.1:3307/${tmpDb}`;

  const adminConn = await mysql.createConnection(adminUrl);
  const previousDbUrl = process.env.DATABASE_URL;
  let prisma: PrismaClient | null = null;

  try {
    await adminConn.query(`CREATE DATABASE \`${tmpDb}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    const tmpConn = await mysql.createConnection({ uri: tmpUrl, multipleStatements: true });

    // Clone only the minimal referenced table DDLs from nidhi_sandbox_local (read-only metadata)
    // and execute the real migration SQL file for nidhi_statutory_overrides + triggers.
    for (const table of ['tenants', 'branches', 'users', 'app_settings', 'audit_logs', 'nidhi_policy_versions', 'nidhi_policy_approvals', 'nidhi_regulatory_bundles', 'nidhi_company_applicability_profiles']) {
      const [rows] = await adminConn.query(`SHOW CREATE TABLE \`${table}\``);
      const createSql = (rows as Array<Record<string, string>>)[0]['Create Table'];
      await tmpConn.query('SET FOREIGN_KEY_CHECKS = 0');
      await tmpConn.query(createSql);
      await tmpConn.query('SET FOREIGN_KEY_CHECKS = 1');
    }

    const migrationSql = readFileSync(
      'prisma/migrations/20261225120000_nidhi_policy_governance_overrides/migration.sql',
      'utf8',
    );
    await tmpConn.query(migrationSql);

    // Confirm both triggers installed
    const [triggers] = await tmpConn.query(
      'SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ? AND EVENT_OBJECT_TABLE = ?',
      [tmpDb, 'nidhi_statutory_overrides'],
    );
    const triggerNames = (triggers as Array<{ TRIGGER_NAME: string }>).map((r) => r.TRIGGER_NAME).sort();
    assert.deepEqual(triggerNames, [
      'nidhi_stat_override_immutable_approved',
      'nidhi_stat_override_no_delete',
    ]);

    process.env.DATABASE_URL = tmpUrl;
    const dbMod = await import('@/lib/db');
    prisma = dbMod.default as unknown as PrismaClient;

    // Re-point the imported modules to tmpDb via fresh env before first query.
    // Note: if lib/db cached an earlier URL, use direct tmpPrisma assertions for SQL triggers
    // and swap DATABASE_URL checks cleanly.
    const tmpPrisma = new PrismaClient({ datasourceUrl: tmpUrl });
    try {
      const tenantA = `ten-a-${suffix}`;
      const tenantB = `ten-b-${suffix}`;
      const branchA = `br-a-${suffix}`;

      await tmpPrisma.tenant.createMany({
        data: [
          { id: tenantA, name: 'Test Nidhi A', slug: `nidhi-a-${suffix}`, status: 'active' },
          { id: tenantB, name: 'Test Nidhi B', slug: `nidhi-b-${suffix}`, status: 'active' },
        ],
      });
      await tmpPrisma.branch.create({
        data: { id: branchA, tenantId: tenantA, name: 'Head Office', code: 'HO', status: 'active' },
      });

      const makerId = `maker-${suffix}`;
      const mgmtId = `mgmt-${suffix}`;
      const checkerId = `checker-${suffix}`;
      const adminId = `sysadmin-${suffix}`;
      const caId = `ca-${suffix}`;
      await tmpPrisma.user.createMany({
        data: [
          { id: makerId, tenantId: tenantA, branchId: branchA, appType: 'microlending', name: 'Maker', username: makerId, phone: '9000000001', passwordHash: 'x', role: 'admin', status: 'active' },
          { id: mgmtId, tenantId: tenantA, branchId: branchA, appType: 'microlending', name: 'MD', username: mgmtId, phone: '9000000002', passwordHash: 'x', role: 'admin', status: 'active' },
          { id: checkerId, tenantId: tenantA, branchId: branchA, appType: 'microlending', name: 'Checker', username: checkerId, phone: '9000000003', passwordHash: 'x', role: 'admin', status: 'active' },
          { id: adminId, tenantId: tenantA, branchId: branchA, appType: 'microlending', name: 'SysAdmin', username: adminId, phone: '9000000004', passwordHash: 'x', role: 'superadmin', status: 'active' },
          { id: caId, tenantId: tenantA, branchId: branchA, appType: 'microlending', name: 'CA', username: caId, phone: '9000000005', passwordHash: 'x', role: 'admin', status: 'active' },
        ],
      });
      const grants = [
        { id: 'g1', userId: makerId, role: 'maker', branchId: '*', grantedById: adminId, grantedAt: '2026-01-01T00:00:00.000Z', expiresAt: null, revokedAt: null, revokedById: null, reason: 'Maker', isDelegation: false },
        { id: 'g2', userId: mgmtId, role: 'management_authority', branchId: '*', grantedById: adminId, grantedAt: '2026-01-01T00:00:00.000Z', expiresAt: null, revokedAt: null, revokedById: null, reason: 'MD', isDelegation: true, delegationRef: 'BR-DELEG-01' },
        { id: 'g3', userId: checkerId, role: 'checker', branchId: '*', grantedById: adminId, grantedAt: '2026-01-01T00:00:00.000Z', expiresAt: null, revokedAt: null, revokedById: null, reason: 'Checker', isDelegation: false },
      ];
      const profs = [
        { id: 'p1', userId: caId, designation: 'chartered_accountant', branchId: '*', registrationBody: 'ICAI', membershipOrLicenseNo: 'ICAI-001', credentialStatus: 'VERIFIED', credentialEvidenceId: null, grantedById: adminId, grantedAt: '2026-01-01T00:00:00.000Z', verifiedById: adminId, verifiedAt: '2026-01-01T00:00:00.000Z', expiresAt: null, revokedAt: null, revokedById: null, reason: 'CA' },
      ];
      await tmpPrisma.appSetting.createMany({
        data: [
          { tenantId: tenantA, key: 'nidhi_authority_grants', value: JSON.stringify(grants), group: 'nidhi_authority' },
          { tenantId: tenantA, key: 'nidhi_professional_designations', value: JSON.stringify(profs), group: 'nidhi_authority' },
          { tenantId: tenantB, key: 'nidhi_authority_grants', value: JSON.stringify([
            { id: 'gb1', userId: makerId, role: 'maker', branchId: '*', grantedById: adminId, grantedAt: '2026-01-01T00:00:00.000Z', expiresAt: null, revokedAt: null, revokedById: null, reason: 'Maker B', isDelegation: false },
          ]), group: 'nidhi_authority' },
        ],
      });

      const ovMod = await import('@/lib/nidhi/regulatory/statutoryOverride');
      const opMod = await import('@/lib/nidhi/governanceOperationalPolicies');
      const scopeBase = { tenantId: tenantA, appType: 'microlending', branchId: branchA };
      const maker = { ...scopeBase, userId: makerId, role: 'admin' };
      const mgmt = { ...scopeBase, userId: mgmtId, role: 'admin' };
      const checker = { ...scopeBase, userId: checkerId, role: 'admin' };
      const sysadmin = { ...scopeBase, userId: adminId, role: 'superadmin' };
      const ca = { ...scopeBase, userId: caId, role: 'admin' };
      const tenantBMaker = { tenantId: tenantB, appType: 'microlending', branchId: branchA, userId: makerId, role: 'admin' };

      // 1. System Admin denied override creation
      await assert.rejects(
        () => ovMod.createStatutoryOverrideDraft(sysadmin, {
          overrideCode: 'OVR-SYS-DENY',
          scopeType: 'COMPANY',
          statutoryRuleCode: 'RULE_13_6_RATE_REDUCTION',
          statutorySourceRef: 'Nidhi Rules 2014 Rule 13(6)',
          overrideSubject: 'PREMATURE_CLOSURE_STATUTORY',
          overrideType: 'COMPANY_EXCEPTION',
          originalStatutoryValue: { penaltyRateReductionPct: '2.00' },
          proposedOverrideValue: { penaltyRateReductionPct: '1.00' },
          reason: 'Should fail because superadmin lacks override create authority',
          businessJustification: 'Security test',
          effectiveFrom: '2026-01-01',
          effectiveTo: '2027-12-31',
        }),
        /NIDHI_GOVERNANCE_PERMISSION_DENIED:statutory_override\.create/,
      );

      // 2. Full lifecycle for VERIFIED_STATUTORY_EXCEPTION (REGULATORY_AMENDMENT with external CS evidence)
      const draft = await ovMod.createStatutoryOverrideDraft(maker, {
        overrideCode: 'OVR-AMEND-01',
        scopeType: 'COMPANY',
        statutoryRuleCode: 'RULE_13_6_RATE_REDUCTION',
        statutorySourceRef: 'Nidhi Rules, 2014 — Rule 13(6)',
        overrideSubject: 'PREMATURE_CLOSURE_STATUTORY',
        overrideType: 'REGULATORY_AMENDMENT',
        originalStatutoryValue: { penaltyRateReductionPct: '2.00' },
        proposedOverrideValue: { penaltyRateReductionPct: '1.50' },
        reason: 'Hypothetical statutory amendment test case',
        legalRegulatoryBasis: 'MCA Gazette G.S.R. 000(E) test ref',
        businessJustification: 'Align system pending release',
        effectiveFrom: '2026-01-01',
        effectiveTo: '2027-12-31',
      });
      assert.equal(draft.workflowStatus, 'DRAFT');
      assert.equal(draft.liveTransactionEligible, false);

      await assert.rejects(() => ovMod.updateStatutoryOverrideDraft(maker, draft.id, {
        scopeType: 'BRANCH', scopeTargetRef: 'other-branch',
      }), /NIDHI_OVERRIDE_NOT_FOUND/);
      await assert.rejects(() => ovMod.updateStatutoryOverrideDraft(maker, draft.id, { reason: '' }));
      await ovMod.updateStatutoryOverrideDraft(maker, draft.id, { scopeType: 'BRANCH' });
      const elsewhere = { ...maker, branchId: 'other-branch' };
      assert.equal((await ovMod.listStatutoryOverrides(elsewhere)).length, 0);
      await assert.rejects(() => ovMod.submitStatutoryOverride(elsewhere, draft.id), /NIDHI_OVERRIDE_NOT_FOUND/);
      const restored = await ovMod.updateStatutoryOverrideDraft(maker, draft.id, { scopeType: 'COMPANY' });
      assert.equal(restored.branchId, null);
      assert.equal(restored.scopeTargetRef, null);

      // CA cannot activate override
      await assert.rejects(() => ovMod.activateStatutoryOverride(ca, draft.id), /NIDHI_GOVERNANCE_PERMISSION_DENIED:statutory_override\.activate/);

      const submitted = await ovMod.submitStatutoryOverride(maker, draft.id);
      for (const actor of [ca, checker]) {
        await assert.rejects(() => ovMod.rejectStatutoryOverride(actor, draft.id, 'Out of scope'),
          /NIDHI_GOVERNANCE_PERMISSION_DENIED/);
      }
      assert.equal(submitted.workflowStatus, 'PROFESSIONAL_REVIEW');
      assert.equal(submitted.complianceStatus, 'PENDING_COMPLIANCE_REVIEW');

      // Missing professional review blocks company authority approval
      await assert.rejects(
        () => ovMod.approveStatutoryOverrideCompanyAuthority(mgmt, {
          overrideId: draft.id,
          boardResolutionRef: 'BR-2026-01',
          authorityEvidenceHash: 'b'.repeat(64),
        }),
        /NIDHI_OVERRIDE_PROFESSIONAL_REVIEW_INCOMPLETE/,
      );

      // External CS evidence upload advances without requiring a CS user login
      const reviewed = await ovMod.recordStatutoryOverrideProfessionalReview(maker, {
        overrideId: draft.id,
        slot: 'CS_OR_LEGAL',
        discipline: 'CS',
        mode: 'EXTERNAL_UPLOADED_EVIDENCE',
        reviewerName: 'External CS Name',
        registrationNo: 'ICSI-99999',
        decision: 'APPROVED',
        opinionSupportsLegality: true,
        summaryNotes: 'Verified amendment gazette wording.',
        evidenceRef: 'DOC-CS-100',
        evidenceHash: 'a'.repeat(64),
      });
      assert.equal(reviewed.workflowStatus, 'COMPANY_AUTHORITY_APPROVAL');

      // Ordinary Checker cannot skip Company Authority approval
      await assert.rejects(
        () => ovMod.approveStatutoryOverrideChecker(checker, draft.id),
        /NIDHI_OVERRIDE_NOT_AWAITING_CHECKER_APPROVAL/,
      );

      const authApproved = await ovMod.approveStatutoryOverrideCompanyAuthority(mgmt, {
        overrideId: draft.id,
        boardResolutionRef: 'BR-2026-01',
        authorityEvidenceHash: 'b'.repeat(64),
      });
      assert.equal(authApproved.workflowStatus, 'AUTHORIZED_CHECKER_APPROVAL');

      const checkerApproved = await ovMod.approveStatutoryOverrideChecker(checker, draft.id, 'Checked evidence');
      assert.equal(checkerApproved.workflowStatus, 'APPROVED');
      assert.equal(checkerApproved.liveTransactionEligible, false);

      await assert.rejects(() => ovMod.activateStatutoryOverride(checker, draft.id, '2027-12-31'),
        /NIDHI_OVERRIDE_EFFECTIVE_WINDOW_INVALID/);
      const active = await ovMod.activateStatutoryOverride(checker, draft.id, '2026-06-15');
      assert.equal(active.workflowStatus, 'ACTIVE');
      assert.equal(active.complianceStatus, 'VERIFIED_STATUTORY_EXCEPTION');
      assert.equal(active.liveTransactionEligible, true);
      const { resolveGovernancePolicyInTx } = await import('@/lib/nidhi/regulatory/policyResolver');
      const resolved = await resolveGovernancePolicyInTx(tmpPrisma, scopeBase, {
        statutoryRuleCode: active.statutoryRuleCode,
        originalStatutoryValue: active.originalStatutoryValue,
        valueDate: '2026-06-15',
      });
      assert.equal(resolved.appliedOverride?.id, active.id);
      assert.equal(resolved.configurationApproved, false);
      assert.equal(resolved.liveTransactionEligible, false);

      // Cross-company isolation: tenant B cannot see or revoke tenant A override
      const listB = await ovMod.listStatutoryOverrides(tenantBMaker);
      assert.equal(listB.length, 0);
      await assert.rejects(() => ovMod.revokeStatutoryOverride(tenantBMaker, draft.id, 'cross tenant attempt'), /NIDHI_GOVERNANCE_PERMISSION_DENIED|NIDHI_OVERRIDE_NOT_FOUND/);

      // MySQL immutability trigger rejects direct mutation of proposed value or DELETE
      await assert.rejects(
        () => tmpConn.query(
          'UPDATE nidhi_statutory_overrides SET proposed_override_value_json = ? WHERE id = ?',
          [JSON.stringify({ penaltyRateReductionPct: '0.00' }), draft.id],
        ),
        /IMMUTABLE_NIDHI_STATUTORY_OVERRIDE/,
      );
      await assert.rejects(
        () => tmpConn.query('DELETE FROM nidhi_statutory_overrides WHERE id = ?', [draft.id]),
        /IMMUTABLE_NIDHI_STATUTORY_OVERRIDE/,
      );

      // Revocation succeeds through allowed transition and disables live eligibility
      const revoked = await ovMod.revokeStatutoryOverride(checker, draft.id, 'Superseded by final notification');
      assert.equal(revoked.workflowStatus, 'REVOKED');
      assert.equal(revoked.complianceStatus, 'EXPIRED_EXCEPTION');
      assert.equal(revoked.liveTransactionEligible, false);

      // 3. COMPANY_EXCEPTION remains NON_COMPLIANT_DEVIATION and blocked from live settlement
      const exc = await ovMod.createStatutoryOverrideDraft(maker, {
        overrideCode: 'OVR-EXC-01',
        scopeType: 'COMPANY',
        statutoryRuleCode: 'RULE_13_6_RATE_REDUCTION',
        statutorySourceRef: 'Nidhi Rules, 2014 — Rule 13(6)',
        overrideSubject: 'PREMATURE_CLOSURE_STATUTORY',
        overrideType: 'COMPANY_EXCEPTION',
        originalStatutoryValue: { penaltyRateReductionPct: '2.00' },
        proposedOverrideValue: { penaltyRateReductionPct: '1.00' },
        reason: 'Internal company exception test case',
        businessJustification: 'Retention campaign test',
        effectiveFrom: '2026-01-01',
        effectiveTo: '2027-12-31',
      });
      await ovMod.submitStatutoryOverride(maker, exc.id);
      await ovMod.recordStatutoryOverrideProfessionalReview(maker, {
        overrideId: exc.id,
        slot: 'CS_OR_LEGAL',
        discipline: 'CS',
        mode: 'EXTERNAL_UPLOADED_EVIDENCE',
        reviewerName: 'External CS Name',
        decision: 'CONDITIONAL',
        opinionSupportsLegality: false,
        summaryNotes: 'Not a statutory exemption; internal deviation only.',
        evidenceRef: 'DOC-CS-101',
        evidenceHash: 'c'.repeat(64),
      });
      await ovMod.approveStatutoryOverrideCompanyAuthority(mgmt, {
        overrideId: exc.id,
        boardResolutionRef: 'BR-2026-02',
        authorityEvidenceHash: 'd'.repeat(64),
      });
      await ovMod.approveStatutoryOverrideChecker(checker, exc.id);
      const excActive = await ovMod.activateStatutoryOverride(checker, exc.id, '2026-06-15');
      assert.equal(excActive.complianceStatus, 'NON_COMPLIANT_DEVIATION');
      assert.equal(excActive.simulationEligible, true);
      assert.equal(excActive.liveTransactionEligible, false);

      // 4. Category C operational policy Maker-Checker lifecycle + self-approval block
      const op1 = await opMod.proposeOperationalPolicy(maker, {
        policyType: 'OPERATIONAL_APPROVAL_LIMITS',
        policyCode: 'OP-LIM-01',
        title: 'Standard Branch Limits 2026',
        boardResolutionRef: 'BR-2026-03',
        payload: {
          branchManagerPrematureClosureLimit: '100000.00',
          branchManagerForeclosureLimit: '200000.00',
          checkerRoutineLimit: '500000.00',
          escalationThreshold: '1000000.00',
          requiredDocuments: ['KYC', 'Passbook'],
        },
      });
      await assert.rejects(
        () => opMod.approveOperationalPolicy(maker, op1.id),
        /NIDHI_GOVERNANCE_PERMISSION_DENIED:operational_limits\.approve/,
      );
      const op1Active = await opMod.approveOperationalPolicy(checker, op1.id);
      assert.equal(op1Active.status, 'ACTIVE');

      const op2 = await opMod.proposeOperationalPolicy(mgmt, {
        policyType: 'OPERATIONAL_APPROVAL_LIMITS',
        policyCode: 'OP-LIM-01',
        title: 'Revised Branch Limits 2026',
        delegatedAuthorityRef: 'BR-DELEG-01',
        payload: {
          branchManagerPrematureClosureLimit: '150000.00',
          branchManagerForeclosureLimit: '250000.00',
          checkerRoutineLimit: '600000.00',
          escalationThreshold: '1200000.00',
          requiredDocuments: ['KYC', 'Passbook', 'Application'],
        },
      });
      assert.equal(op2.versionNumber, 2);
      await opMod.approveOperationalPolicy(checker, op2.id);
      const allOps = await opMod.listOperationalPolicies(checker, 'OPERATIONAL_APPROVAL_LIMITS');
      assert.equal(allOps.find((p) => p.id === op1.id)?.status, 'SUPERSEDED');
      assert.equal(allOps.find((p) => p.id === op2.id)?.status, 'ACTIVE');

      const dash = await opMod.getComplianceGovernanceDashboard(checker, '2026-06-15');
      const expiredDashboard = await opMod.getComplianceGovernanceDashboard(checker, '2027-12-31');
      assert.equal(expiredDashboard.activeOverrides, 0);
      assert.equal(expiredDashboard.liveEligibleOverrides, 0);
      assert.equal(dash.activeOverrides, 1);
      assert.equal(dash.liveEligibleOverrides, 0);
      assert.equal(dash.nonCompliantDeviations, 1);
      assert.equal(dash.activeOperationalPolicies, 1);

      const audits = await tmpPrisma.auditLog.findMany({ where: { tenantId: tenantA } });
      const actions = new Set(audits.map((a) => a.action));
      assert.ok(actions.has('nidhi_statutory_override_created'));
      assert.ok(actions.has('nidhi_statutory_override_submitted'));
      assert.ok(actions.has('nidhi_statutory_override_professional_review'));
      assert.ok(actions.has('nidhi_statutory_override_authority_approved'));
      assert.ok(actions.has('nidhi_statutory_override_checker_approved'));
      assert.ok(actions.has('nidhi_statutory_override_activated'));
      assert.ok(actions.has('nidhi_statutory_override_revoked'));
      assert.ok(actions.has('nidhi_operational_policy_submitted'));
      assert.ok(actions.has('nidhi_operational_policy_activated'));
    } finally {
      await tmpPrisma.$disconnect();
      await tmpConn.end();
    }
  } finally {
    if (prisma) await prisma.$disconnect().catch(() => {});
    await adminConn.query(`DROP DATABASE IF EXISTS \`${tmpDb}\``).catch(() => {});
    await adminConn.end();
    if (previousDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDbUrl;
  }
});
