import 'server-only';

import { Prisma } from '@prisma/client';
import prisma from '@/lib/db';
import { formatBusinessDate, startOfBusinessTomorrow } from '@/lib/businessTime';
import { getNidhiCustomerProfile, getNidhiEdition, NIDHI_APP_TYPE } from '@/lib/nidhi/edition';
import { classifyNidhiLoanNpa } from '@/lib/nidhi/lending';
import { readV2LoanContract } from '@/lib/nidhi/loanV2Contract';
import { readV2LoanEconomics } from '@/lib/nidhi/loanV2Servicing';
import {
  buildAuthoritativeEntityComplianceSnapshot,
  buildNdh3Workpaper,
  NIDHI_REPORT_CATALOGUE,
  readEffectiveNidhiLoanPrincipal,
} from '@/lib/nidhi/reports';
import { getNidhiCustomerReportAuthority, isCurrentNidhiRegister, type GovernanceScopeActor } from './customerGovernance';
import { formatCsvRows, withNidhiDemoCsvWatermark } from './demoGuards';

export { formatCsvRows, withNidhiDemoCsvWatermark };

function maskTail(value: string | null | undefined, visible = 4): string {
  const raw = (value ?? '').trim();
  if (!raw) return '-';
  if (raw.length <= visible) return '*'.repeat(raw.length);
  return `${'*'.repeat(Math.max(4, raw.length - visible))}${raw.slice(-visible)}`;
}

function finalizeNidhiReportResult(
  result: { filename: string; csv: string },
  asOf: string,
): { filename: string; csv: string } {
  const edition = getNidhiEdition();
  if (!edition) return result;
  const profile = getNidhiCustomerProfile();
  const mode = profile?.workspace === 'hosted_demo' ? `hosted_demo:${profile.demoMode}` : (profile?.workspace ?? 'sandbox');
  return {
    filename: result.filename,
    csv: withNidhiDemoCsvWatermark(result.csv, { mode, asOf }),
  };
}

export async function generateNidhiCustomerReportCsv(
  actor: GovernanceScopeActor,
  reportCode: string,
  asOf: string,
): Promise<{ filename: string; csv: string }> {
  const generated = await buildNidhiCustomerReportCsvBody(actor, reportCode, asOf);
  return finalizeNidhiReportResult(generated, asOf);
}

async function buildNidhiCustomerReportCsvBody(
  actor: GovernanceScopeActor,
  reportCode: string,
  asOf: string,
): Promise<{ filename: string; csv: string }> {
  const scope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, branchId: actor.branchId };
  const tenantScope = { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE };
  const now = new Date();
  const asOfEnd = new Date(startOfBusinessTomorrow(new Date(`${asOf}T00:00:00.000Z`)).getTime() - 1);
  const asOfDay = new Date(`${asOf}T00:00:00.000Z`);
  const def = NIDHI_REPORT_CATALOGUE.find((item) => item.code === reportCode);
  const isPolicyRegister = reportCode === 'POLICY_VERSIONS_REGISTER' || reportCode === 'POLICY_DECISIONS_REGISTER';
  if (!def && reportCode !== 'compliance' && !isPolicyRegister) throw new Error('NIDHI_REPORT_NOT_FOUND');
  const authority = await getNidhiCustomerReportAuthority(actor);
  if (reportCode === 'compliance' || def?.scope === 'company_authorized') {
    if (!authority.company) throw new Error('NIDHI_POLICY_CHECKER_REQUIRED');
  } else if (!authority.branch) {
    throw new Error('NIDHI_POLICY_AUTHORITY_DENIED');
  }
  if (isCurrentNidhiRegister(reportCode) && asOf !== formatBusinessDate(now)) {
    throw new Error('NIDHI_REPORT_HISTORICAL_UNAVAILABLE');
  }

  if (reportCode === 'compliance' || reportCode === 'RULE_14_RESERVE_SNAPSHOT') {
    const snapshot = await buildAuthoritativeEntityComplianceSnapshot(actor, asOf);
    const rows: Array<Array<string | number | boolean | null>> = [
      ['report', reportCode],
      ['asOfDate', snapshot.asOfDate],
      ['overallStatus', snapshot.overallStatus],
      ['dataAvailable', snapshot.dataAvailable],
      ['executionAllowed', snapshot.executionAllowed],
      ...Object.entries(snapshot.metrics),
      ...snapshot.reviewReasons.map((reason) => ['reviewReason', reason]),
    ];
    return {
      filename: `nidhi-local-${reportCode.toLowerCase()}-${asOf}.csv`,
      csv: formatCsvRows(['field', 'value'], rows),
    };
  }

  switch (reportCode) {
    case 'MEMBER_REGISTER': {
      const members = await prisma.nidhiMemberProfile.findMany({
        where: { ...scope, createdAt: { lte: asOfEnd }, customer: { ...scope, deletedAt: null } },
        orderBy: [{ memberNumber: 'asc' }],
        include: { customer: { select: { customerCode: true, name: true, phone: true, kycStatus: true } } },
      });
      return {
        filename: `nidhi-member-register-${asOf}.csv`,
        csv: formatCsvRows(
          ['memberNumber', 'customerCode', 'name', 'maskedPhone', 'kycStatus', 'membershipStatus', 'joinedAt'],
          members.map((m) => [
            m.memberNumber,
            m.customer.customerCode,
            m.customer.name,
            maskTail(m.customer.phone),
            m.customer.kycStatus,
            m.membershipStatus,
            m.joinedAt ? m.joinedAt.toISOString().slice(0, 10) : '',
          ]),
        ),
      };
    }
    case 'SHARE_ALLOTMENT_AND_TRANSFER': {
      const [allotments, transfers] = await Promise.all([
        prisma.nidhiShareAllotment.findMany({
          where: {
            ...scope,
            allotmentDate: { lte: asOfDay },
            event: {
              ...scope,
              businessDate: { lte: asOfDay },
              OR: [{ reversal: { is: null } }, { reversal: { is: { ...scope, businessDate: { gt: asOfDay } } } }],
            },
          },
          orderBy: { allotmentDate: 'asc' },
          include: { memberProfile: { select: { memberNumber: true } } },
        }),
        prisma.nidhiShareTransfer.findMany({
          where: { ...scope, createdAt: { lte: asOfEnd } },
          orderBy: { createdAt: 'asc' },
        }),
      ]);
      const rows: Array<Array<string | number>> = [
        ...allotments.map((a) => [
          'ALLOTMENT',
          a.allotmentDate.toISOString().slice(0, 10),
          a.memberProfile.memberNumber,
          a.certificateNo,
          `${a.distinctiveFrom}-${a.distinctiveTo}`,
          a.shareCount,
          a.paidAmount.toFixed(2),
          'ALLOTTED',
          'ALLOTMENT',
        ]),
        ...transfers.map((t) => [
          'TRANSFER',
          t.createdAt.toISOString().slice(0, 10),
          t.fromMemberId,
          t.toMemberId,
          t.requestKey,
          t.shares,
          '0.00',
          t.status,
          t.reason.startsWith('TRANSMISSION [') ? 'TRANSMISSION' : 'TRANSFER',
        ]),
      ];
      return {
        filename: `nidhi-share-allotment-transfer-${asOf}.csv`,
        csv: formatCsvRows(['type', 'date', 'memberOrFrom', 'refOrTo', 'rangeOrKey', 'shares', 'amount', 'status', 'movementType'], rows),
      };
    }
    case 'DIVIDEND_REGISTER': {
      const declarations = await prisma.nidhiDividendDeclaration.findMany({
        where: { ...tenantScope, recordDate: { lte: asOfDay } },
        orderBy: { recordDate: 'desc' },
      });
      return {
        filename: `nidhi-dividend-register-${asOf}.csv`,
        csv: formatCsvRows(
          ['fyCode', 'resolutionRef', 'recordDate', 'eligibleShares', 'dividendRatePct', 'totalGross', 'status'],
          declarations.map((d) => [
            d.fyCode,
            d.resolutionRef,
            d.recordDate.toISOString().slice(0, 10),
            d.eligibleShares,
            d.dividendRatePct.toFixed(2),
            d.totalGross.toFixed(2),
            d.status,
          ]),
        ),
      };
    }
    case 'FD_RD_DEPOSIT_LEDGER': {
      const effectiveEventWhere = {
        ...scope,
        businessDate: { lte: asOfDay },
        OR: [{ reversal: { is: null } }, { reversal: { is: { ...scope, businessDate: { gt: asOfDay } } } }],
      };
      const accounts = await prisma.nidhiDepositAccount.findMany({
        where: { ...scope, openedOn: { lte: asOfDay } },
        orderBy: { openedOn: 'desc' },
        include: {
          memberProfile: { select: { memberNumber: true, customer: { select: { name: true } } } },
          productVersion: { select: { versionCode: true, product: { select: { code: true } } } },
        },
      });
      const accountIds = accounts.map((a) => a.id);
      const [contribs, accruals, revisions, paidEvents, liens, settlements] = accountIds.length > 0
        ? await Promise.all([
            prisma.nidhiDepositContribution.groupBy({
              by: ['accountId'],
              where: { ...scope, accountId: { in: accountIds }, valueDate: { lte: asOfDay }, event: effectiveEventWhere },
              _sum: { amount: true },
            }),
            prisma.nidhiDepositAccrual.groupBy({
              by: ['accountId'],
              where: { ...scope, accountId: { in: accountIds }, through: { lte: asOfDay }, event: effectiveEventWhere },
              _sum: { amount: true },
            }),
            prisma.nidhiDepositAccrualRevision.groupBy({
              by: ['accountId'],
              where: { ...scope, accountId: { in: accountIds }, through: { lte: asOfDay }, event: effectiveEventWhere },
              _sum: { deltaAmount: true },
            }),
            prisma.nidhiFinancialEvent.findMany({
              where: { ...effectiveEventWhere, subjectRef: { in: accountIds }, kind: { in: ['interest_paid', 'interest_capitalized'] } },
              select: { subjectRef: true, allocation: true },
            }),
            prisma.nidhiDepositReservation.groupBy({
              by: ['accountId'],
              where: {
                ...scope,
                accountId: { in: accountIds },
                reservationType: 'PLEDGE_LIEN',
                status: { in: ['RESERVED', 'ACTIVE'] },
                createdAt: { lte: asOfEnd },
                OR: [{ releasedAt: null }, { releasedAt: { gt: asOfEnd } }],
              },
              _sum: { amount: true },
            }),
            prisma.nidhiDepositSettlement.findMany({
              where: {
                ...scope,
                accountId: { in: accountIds },
                businessDate: { lte: asOfDay },
                status: { in: ['PAYMENT_PENDING', 'UNCLAIMED'] },
              },
              select: { accountId: true, status: true, netPayable: true },
            }),
          ])
        : [[], [], [], [], [], []];

      const contribMap = new Map(contribs.map((r) => [r.accountId, new Prisma.Decimal(r._sum.amount ?? 0)]));
      const accrualMap = new Map<string, Prisma.Decimal>();
      for (const r of accruals) accrualMap.set(r.accountId, (accrualMap.get(r.accountId) ?? new Prisma.Decimal(0)).add(r._sum.amount ?? 0));
      for (const r of revisions) accrualMap.set(r.accountId, (accrualMap.get(r.accountId) ?? new Prisma.Decimal(0)).add(r._sum.deltaAmount ?? 0));
      const paidMap = new Map<string, Prisma.Decimal>();
      for (const ev of paidEvents) {
        const items = Array.isArray(ev.allocation) ? (ev.allocation as Array<{ component?: string; amount?: string }>) : [];
        let amt = paidMap.get(ev.subjectRef) ?? new Prisma.Decimal(0);
        for (const item of items) {
          if (item.amount && (item.component === 'net' || item.component === 'withholding' || item.component === 'interest')) {
            amt = amt.add(item.amount);
          }
        }
        paidMap.set(ev.subjectRef, amt);
      }
      const lienMap = new Map(liens.map((r) => [r.accountId, new Prisma.Decimal(r._sum.amount ?? 0)]));
      const maturedPayableMap = new Map<string, Prisma.Decimal>();
      const unclaimedPayableMap = new Map<string, Prisma.Decimal>();
      for (const s of settlements) {
        if (s.status === 'UNCLAIMED') {
          unclaimedPayableMap.set(s.accountId, (unclaimedPayableMap.get(s.accountId) ?? new Prisma.Decimal(0)).add(s.netPayable));
        } else {
          maturedPayableMap.set(s.accountId, (maturedPayableMap.get(s.accountId) ?? new Prisma.Decimal(0)).add(s.netPayable));
        }
      }

      return {
        filename: `nidhi-current-deposit-contracts-${asOf}.csv`,
        csv: formatCsvRows(
          ['accountNumber', 'kind', 'memberNumber', 'memberName', 'productCode', 'openedOn', 'maturityDate', 'contractedAmount', 'fundedPrincipal', 'accruedInterest', 'interestPaid', 'activeLienAmount', 'maturedPayable', 'unclaimedPayable', 'contractAnnualRate', 'currentAccountStatus'],
          accounts.map((a) => [
            a.accountNumber,
            a.kind,
            a.memberProfile.memberNumber,
            a.memberProfile.customer.name,
            `${a.productVersion.product.code}:${a.productVersion.versionCode}`,
            a.openedOn.toISOString().slice(0, 10),
            a.maturityDate.toISOString().slice(0, 10),
            a.contractedAmount.toFixed(2),
            (contribMap.get(a.id) ?? new Prisma.Decimal(0)).toFixed(2),
            (accrualMap.get(a.id) ?? new Prisma.Decimal(0)).toFixed(2),
            (paidMap.get(a.id) ?? new Prisma.Decimal(0)).toFixed(2),
            (lienMap.get(a.id) ?? new Prisma.Decimal(0)).toFixed(2),
            (maturedPayableMap.get(a.id) ?? new Prisma.Decimal(0)).toFixed(2),
            (unclaimedPayableMap.get(a.id) ?? new Prisma.Decimal(0)).toFixed(2),
            a.annualRate.toFixed(2),
            a.status,
          ]),
        ),
      };
    }
    case 'RD_ARREARS_AGEING': {
      const installments = await prisma.nidhiDepositInstallment.findMany({
        where: {
          ...scope,
          dueDate: { lte: asOfDay },
          account: { kind: 'RD', status: { in: ['active', 'matured_unpaid'] } },
        },
        include: {
          account: {
            select: {
              accountNumber: true,
              memberProfile: { select: { memberNumber: true, customer: { select: { name: true } } } },
            },
          },
          allocations: {
            where: {
              contribution: {
                valueDate: { lte: asOfDay },
                event: {
                  ...scope,
                  businessDate: { lte: asOfDay },
                  OR: [{ reversal: { is: null } }, { reversal: { is: { ...scope, businessDate: { gt: asOfDay } } } }],
                },
              },
            },
            select: { amount: true },
          },
        },
        orderBy: [{ dueDate: 'asc' }, { sequence: 'asc' }],
      });
      const rows = installments.flatMap((inst) => {
        const allocated = inst.allocations.reduce((s, al) => s.add(al.amount), new Prisma.Decimal(0));
        const shortfall = inst.amount.minus(allocated);
        if (shortfall.lte(0)) return [];
        const daysPastDue = Math.max(0, Math.floor((asOfDay.getTime() - inst.dueDate.getTime()) / 86_400_000));
        const bucket = daysPastDue <= 0 ? 'DUE_TODAY' : daysPastDue <= 30 ? '1_30_DAYS' : daysPastDue <= 60 ? '31_60_DAYS' : daysPastDue <= 90 ? '61_90_DAYS' : '90_PLUS_DAYS';
        return [[
          inst.account.accountNumber,
          inst.account.memberProfile.memberNumber,
          inst.account.memberProfile.customer.name,
          inst.sequence,
          inst.dueDate.toISOString().slice(0, 10),
          inst.amount.toFixed(2),
          allocated.toFixed(2),
          shortfall.toFixed(2),
          daysPastDue,
          bucket,
        ]];
      });
      return {
        filename: `nidhi-rd-arrears-ageing-${asOf}.csv`,
        csv: formatCsvRows(
          ['accountNumber', 'memberNumber', 'memberName', 'sequence', 'dueDate', 'dueAmount', 'allocatedAmount', 'shortfall', 'daysPastDue', 'ageingBucket'],
          rows,
        ),
      };
    }
    case 'UPCOMING_MATURITIES': {
      const horizon = new Date(asOfDay.getTime() + 90 * 86_400_000);
      const accounts = await prisma.nidhiDepositAccount.findMany({
        where: {
          ...scope,
          status: { in: ['active', 'matured_unpaid'] },
          maturityDate: { lte: horizon },
        },
        orderBy: { maturityDate: 'asc' },
        include: {
          memberProfile: { select: { memberNumber: true, customer: { select: { name: true } } } },
          productVersion: { select: { versionCode: true, product: { select: { code: true } } } },
          reservations: {
            where: {
              reservationType: 'PLEDGE_LIEN',
              status: { in: ['RESERVED', 'ACTIVE'] },
              createdAt: { lte: asOfEnd },
              OR: [{ releasedAt: null }, { releasedAt: { gt: asOfEnd } }],
            },
            select: { id: true },
          },
        },
      });
      return {
        filename: `nidhi-upcoming-maturities-${asOf}.csv`,
        csv: formatCsvRows(
          ['accountNumber', 'kind', 'memberNumber', 'memberName', 'scheme', 'openedOn', 'maturityDate', 'contractedAmount', 'annualRate', 'activeLiens', 'status'],
          accounts.map((a) => [
            a.accountNumber,
            a.kind,
            a.memberProfile.memberNumber,
            a.memberProfile.customer.name,
            `${a.productVersion.product.code}:${a.productVersion.versionCode}`,
            a.openedOn.toISOString().slice(0, 10),
            a.maturityDate.toISOString().slice(0, 10),
            a.contractedAmount.toFixed(2),
            a.annualRate.toFixed(2),
            a.reservations.length,
            a.status,
          ]),
        ),
      };
    }
    case 'DEPOSIT_INTEREST_SUMMARY': {
      const effectiveEventWhere = {
        ...scope,
        businessDate: { lte: asOfDay },
        OR: [{ reversal: { is: null } }, { reversal: { is: { ...scope, businessDate: { gt: asOfDay } } } }],
      };
      const accountSelect = {
        accountNumber: true,
        kind: true,
        status: true,
        annualRate: true,
        memberProfile: { select: { memberNumber: true } },
      } as const;
      const [accruals, revisions] = await Promise.all([
        prisma.nidhiDepositAccrual.findMany({
          where: { ...scope, through: { lte: asOfDay }, event: effectiveEventWhere },
          include: { account: { select: accountSelect } },
          orderBy: { through: 'asc' },
        }),
        prisma.nidhiDepositAccrualRevision.findMany({
          where: { ...scope, through: { lte: asOfDay }, event: effectiveEventWhere },
          include: { account: { select: accountSelect } },
          orderBy: [{ through: 'asc' }, { revision: 'asc' }],
        }),
      ]);
      const byAccount = new Map<string, {
        accountNumber: string;
        kind: string;
        memberNumber: string;
        annualRate: string;
        status: string;
        lastAccruedThrough: string;
        totalAccrued: Prisma.Decimal;
      }>();
      const applyAccrualRow = (
        accountId: string,
        account: { accountNumber: string; kind: string; status: string; annualRate: Prisma.Decimal; memberProfile: { memberNumber: string } },
        through: Date,
        delta: Prisma.Decimal,
      ) => {
        const dt = through.toISOString().slice(0, 10);
        const cur = byAccount.get(accountId) ?? {
          accountNumber: account.accountNumber,
          kind: account.kind,
          memberNumber: account.memberProfile.memberNumber,
          annualRate: account.annualRate.toFixed(2),
          status: account.status,
          lastAccruedThrough: dt,
          totalAccrued: new Prisma.Decimal(0),
        };
        cur.totalAccrued = cur.totalAccrued.add(delta);
        if (dt > cur.lastAccruedThrough) cur.lastAccruedThrough = dt;
        byAccount.set(accountId, cur);
      };
      for (const row of accruals) applyAccrualRow(row.accountId, row.account, row.through, row.amount);
      for (const rev of revisions) applyAccrualRow(rev.accountId, rev.account, rev.through, rev.deltaAmount);
      return {
        filename: `nidhi-deposit-interest-summary-${asOf}.csv`,
        csv: formatCsvRows(
          ['accountNumber', 'kind', 'memberNumber', 'annualRatePct', 'totalAccruedInterest', 'lastAccruedThrough', 'status'],
          Array.from(byAccount.values()).map((r) => [
            r.accountNumber,
            r.kind,
            r.memberNumber,
            r.annualRate,
            r.totalAccrued.toFixed(2),
            r.lastAccruedThrough,
            r.status,
          ]),
        ),
      };
    }
    case 'PRODUCT_VERSION_USAGE': {
      const [versions, accounts] = await Promise.all([
        prisma.nidhiDepositProductVersion.findMany({
          where: scope,
          include: {
            product: { select: { code: true, kind: true } },
          },
          orderBy: [{ effectiveFrom: 'desc' }, { versionCode: 'desc' }],
        }),
        prisma.nidhiDepositAccount.findMany({
          where: scope,
          select: { productVersionId: true, status: true, contractedAmount: true },
        }),
      ]);
      const byVersion = new Map<string, { total: number; active: number; volume: Prisma.Decimal }>();
      for (const acc of accounts) {
        const cur = byVersion.get(acc.productVersionId) ?? { total: 0, active: 0, volume: new Prisma.Decimal(0) };
        cur.total += 1;
        if (acc.status === 'active') cur.active += 1;
        cur.volume = cur.volume.add(acc.contractedAmount);
        byVersion.set(acc.productVersionId, cur);
      }
      return {
        filename: `nidhi-product-version-usage-${asOf}.csv`,
        csv: formatCsvRows(
          ['productCode', 'kind', 'versionCode', 'name', 'status', 'effectiveFrom', 'effectiveTo', 'totalAccounts', 'activeAccounts', 'contractedVolume'],
          versions.map((v) => {
            const stats = byVersion.get(v.id) ?? { total: 0, active: 0, volume: new Prisma.Decimal(0) };
            return [
              v.product.code,
              v.product.kind,
              v.versionCode,
              v.name || v.product.code,
              v.status,
              v.effectiveFrom.toISOString().slice(0, 10),
              v.effectiveTo.toISOString().slice(0, 10),
              stats.total,
              stats.active,
              stats.volume.toFixed(2),
            ];
          }),
        ),
      };
    }
    case 'LOAN_OUTSTANDING_AND_OVERDUE': {
      return prisma.$transaction(async (tx) => {
        const secured = await tx.nidhiSecuredLoan.findMany({
          where: scope,
          select: { loanId: true },
        });
        const loans = await tx.loan.findMany({
          where: {
            ...scope,
            id: { in: secured.map((row) => row.loanId) },
            customer: scope,
          },
          select: { id: true, loanCode: true, customer: { select: { customerCode: true } } },
          orderBy: { loanCode: 'asc' },
        });
        const balances = await readEffectiveNidhiLoanPrincipal(tx, scope, loans.map((loan) => loan.id), asOfDay);
        const rows = loans.flatMap((loan) => {
          const balance = balances.get(loan.id);
          if (!balance) return [];
          const outstanding = balance.funded.minus(balance.repaid);
          if (outstanding.isNegative()) throw new Error('NIDHI_REPORT_LEDGER_EXPOSURE_INVALID');
          if (outstanding.isZero()) return [];
          return [[asOf, loan.loanCode, loan.customer.customerCode, balance.funded.toFixed(2), outstanding.toFixed(2)]];
        });
        return {
          filename: `nidhi-posted-loan-principal-${asOf}.csv`,
          csv: formatCsvRows(['asOfDate', 'loanCode', 'customerCode', 'postedPrincipal', 'outstandingPrincipal'], rows),
        };
      });
    }
    case 'GOLD_CUSTODY_AND_VALUATION': {
      const secured = await prisma.nidhiSecuredLoan.findMany({
        where: { ...scope, goldCollateralId: { not: null } },
        select: { goldCollateralId: true },
      });
      const goldRows = await prisma.goldLoanCollateral.findMany({
        where: {
          id: { in: secured.flatMap((row) => row.goldCollateralId ? [row.goldCollateralId] : []) },
          tenantId: actor.tenantId, branchId: actor.branchId, createdAt: { lte: asOfEnd },
        },
        orderBy: { createdAt: 'desc' },
      });
      return {
        filename: `nidhi-gold-custody-${asOf}.csv`,
        csv: formatCsvRows(
          ['id', 'loanId', 'packetNo', 'grossWeightGrams', 'netWeightGrams', 'assessedValue', 'releaseStatus'],
          goldRows.map((g) => [
            g.id,
            g.loanId ?? '',
            g.packetNo ?? '',
            g.grossWeightGrams.toFixed(3),
            g.netWeightGrams.toFixed(3),
            g.assessedValue ? g.assessedValue.toFixed(2) : '0.00',
            g.releaseStatus,
          ]),
        ),
      };
    }
    case 'NPA_AND_PROVISIONING': {
      return prisma.$transaction(async (tx) => {
        const [loans, securedRows] = await Promise.all([
          tx.loan.findMany({
            where: { ...tenantScope, startDate: { lte: asOfDay }, status: { in: ['active', 'overdue', 'npa'] }, deletedAt: null },
            select: { id: true, loanCode: true, branchId: true, principal: true, outstandingPrincipal: true, npaDaysOverdue: true, npaStatus: true },
          }),
          tx.nidhiSecuredLoan.findMany({
            where: tenantScope,
            select: { loanId: true, tenantId: true, appType: true, branchId: true, schemeVersionId: true, quoteHash: true, v2Contract: true, fundingEventId: true },
          }),
        ]);
        const securedByLoan = new Map(securedRows.map((s) => [s.loanId, s]));
        const v2Loans = loans.filter((l) => Boolean(securedByLoan.get(l.id)?.schemeVersionId));
        const v2Events = v2Loans.length > 0
          ? await tx.nidhiFinancialEvent.findMany({
              where: {
                ...tenantScope,
                subjectRef: { in: v2Loans.map((l) => l.id) },
                businessDate: { lte: asOfDay },
                kind: { in: ['loan_funded', 'loan_v2_bank_receipt'] },
                OR: [{ reversal: { is: null } }, { reversal: { is: { ...tenantScope, businessDate: { gt: asOfDay } } } }],
              },
              orderBy: [{ businessDate: 'asc' }, { sequence: 'asc' }, { id: 'asc' }],
              select: { id: true, subjectRef: true, kind: true, sourceRef: true, businessDate: true, allocation: true },
            })
          : [];
        const eventsByLoan = new Map<string, typeof v2Events>();
        for (const ev of v2Events) {
          const list = eventsByLoan.get(ev.subjectRef) ?? [];
          list.push(ev);
          eventsByLoan.set(ev.subjectRef, list);
        }
        const reportRows: Array<Array<string | number | null>> = [];
        for (const l of loans) {
          const secured = securedByLoan.get(l.id);
          if (!secured) continue;
          let out = (l.outstandingPrincipal ?? l.principal).toFixed(2);
          let daysOverdue = l.npaDaysOverdue;
          let basis = 'CURRENT_SNAPSHOT_UNAVAILABLE_HISTORICAL';
          if (secured.schemeVersionId && secured.v2Contract) {
            const signed = readV2LoanContract(secured, secured);
            const evs = eventsByLoan.get(l.id) ?? [];
            const funded = Boolean(secured.fundingEventId && evs.some((e) => e.id === secured.fundingEventId));
            if (!funded || asOf < signed.contract.startDate) {
              out = '0.00';
              daysOverdue = 0;
              basis = 'PRE_FUNDING_AS_OF';
            } else {
              const receipts = evs
                .filter((e) => e.kind === 'loan_v2_bank_receipt')
                .map((e) => ({ id: e.id, valueDate: e.businessDate.toISOString().slice(0, 10), allocation: e.allocation }));
              const additionalTranches = evs
                .filter((e) => e.kind === 'loan_funded' && e.id !== secured.fundingEventId)
                .map((e) => {
                  const allocs = Array.isArray(e.allocation) ? (e.allocation as Array<{ component?: string; amount?: string }>) : [];
                  const principal = allocs
                    .filter((item) => item.component === 'principal' && item.amount)
                    .reduce((sum, item) => sum.add(item.amount!), new Prisma.Decimal(0));
                  return { reference: e.sourceRef, valueDate: e.businessDate.toISOString().slice(0, 10), amount: principal.toFixed(2) };
                });
              const econ = await readV2LoanEconomics(
                tx,
                secured,
                l.id,
                secured.quoteHash,
                signed,
                asOf,
                receipts,
                additionalTranches,
              );
              out = econ.position.outstandingPrincipal;
              daysOverdue = econ.daysPastDue;
              basis = econ.revision ? 'DERIVED_V2_AS_OF_RESTRUCTURE_HOLD' : 'DERIVED_V2_AS_OF';
            }
          }
          const cls = classifyNidhiLoanNpa({
            outstandingPrincipal: out,
            daysOverdue,
            monthsInNpa: daysOverdue > 90 ? Math.floor((daysOverdue - 90) / 30) : 0,
            isSecured: true,
          });
          reportRows.push([l.loanCode, l.branchId, out, daysOverdue, cls.bucket, cls.ratePct, cls.provisionAmount, basis]);
        }
        return {
          filename: `nidhi-npa-provisioning-${asOf}.csv`,
          csv: formatCsvRows(
            ['loanCode', 'branchId', 'outstandingPrincipal', 'overdueDays', 'npaBucket', 'provisionPct', 'provisionAmount', 'classificationBasis'],
            reportRows,
          ),
        };
      }, { isolationLevel: 'RepeatableRead' });
    }
    case 'TELLER_DAYBOOK_AND_HANDOVER': {
      const sessions = await prisma.nidhiTellerSession.findMany({
        where: { ...scope, businessDate: { lte: asOfDay } },
        orderBy: { businessDate: 'desc' },
      });
      return {
        filename: `nidhi-teller-daybook-${asOf}.csv`,
        csv: formatCsvRows(
          ['businessDate', 'status', 'openingBalance', 'receiptsIn', 'disbursalsOut', 'expectedClosing', 'countedClosing', 'variance', 'receiptCount'],
          sessions.map((s) => [
            s.businessDate.toISOString().slice(0, 10),
            s.status,
            s.openingBalance.toFixed(2),
            s.derivedReceiptsIn.toFixed(2),
            s.derivedDisbursalsOut.toFixed(2),
            s.derivedExpectedClosing.toFixed(2),
            s.countedClosing ? s.countedClosing.toFixed(2) : '',
            s.variance ? s.variance.toFixed(2) : '',
            s.receiptCount,
          ]),
        ),
      };
    }
    case 'GL_TRIAL_BALANCE_AND_REC': {
      const entries = { ...scope, status: 'posted', entryDate: { lte: asOfDay } };
      const [accounts, sums] = await Promise.all([
        prisma.account.findMany({
          where: {
            tenantId: actor.tenantId,
            OR: [
              { isActive: true, deletedAt: null, createdAt: { lte: asOfEnd } },
              { journalLines: { some: { entry: entries } } },
            ],
          },
          orderBy: { code: 'asc' },
          select: { id: true, code: true, name: true, classType: true },
        }),
        prisma.journalLine.groupBy({
          by: ['accountId'],
          where: { entry: entries },
          _sum: { debit: true, credit: true },
        }),
      ]);
      const sumMap = new Map(sums.map((s) => [s.accountId, {
        debit: new Prisma.Decimal(s._sum.debit ?? 0),
        credit: new Prisma.Decimal(s._sum.credit ?? 0),
      }]));
      return {
        filename: `nidhi-trial-balance-${asOf}.csv`,
        csv: formatCsvRows(
          ['asOfDate', 'code', 'name', 'classType', 'debit', 'credit'],
          accounts.map((a) => {
            const totals = sumMap.get(a.id) ?? { debit: new Prisma.Decimal(0), credit: new Prisma.Decimal(0) };
            return [asOf, a.code, a.name, a.classType, totals.debit.toFixed(2), totals.credit.toFixed(2)];
          }),
        ),
      };
    }
    case 'NDH_3_HALF_YEARLY_WORKPAPER': {
      const [snapshot, tenant] = await Promise.all([
        buildAuthoritativeEntityComplianceSnapshot(actor, asOf),
        prisma.tenant.findUnique({ where: { id: actor.tenantId }, select: { name: true } }),
      ]);
      const workpaper = buildNdh3Workpaper({
        halfYearEndDate: asOf,
        dueDate: null,
        companyName: tenant?.name ?? actor.tenantId,
        cin: null,
        snapshot,
      });
      return {
        filename: `nidhi-ndh3-workpaper-${asOf}.csv`,
        csv: formatCsvRows(
          ['field', 'value'],
          [
            ['form', workpaper.form],
            ['halfYearEndDate', workpaper.halfYearEndDate],
            ['statutoryDueDate', workpaper.statutoryDueDate],
            ['companyName', workpaper.companyName],
            ['filingClaim', workpaper.filingClaim],
            ['verifiedByCs', workpaper.verifiedByCs],
            ['statutorySourceId', snapshot.statutoryInputId],
            ['sourceMeasurementDate', snapshot.statutorySource?.measurementDate ?? null],
            ['sourceDocumentRef', snapshot.statutorySource?.documentRef ?? null],
            ['sourceEvidenceHash', snapshot.statutorySource?.evidenceHash ?? null],
            ['csReviewerReferenceRecorded', snapshot.statutorySource?.csReviewerReferenceRecorded ?? false],
            ['complianceStatus', workpaper.complianceStatus],
            ...Object.entries(workpaper.formFields),
            ...workpaper.reviewReasons.map((r) => ['reviewReason', r]),
          ],
        ),
      };
    }
    case 'POLICY_VERSIONS_REGISTER': {
      const versions = await prisma.nidhiPolicyVersion.findMany({
        where: { ...tenantScope, createdAt: { lte: asOfEnd } },
        orderBy: [{ appliesFrom: 'desc' }, { createdAt: 'desc' }],
        include: { approval: { select: { approvedAt: true, checkerId: true, signedEvidenceHash: true } } },
      });
      const rejectionLogs = versions.length > 0 ? await prisma.auditLog.findMany({
        where: {
          tenantId: actor.tenantId,
          entityType: 'nidhi_policy_version',
          entityId: { in: versions.map((v) => v.id) },
          action: 'nidhi_policy_version_rejected',
        },
        select: { entityId: true, userId: true, newValue: true, createdAt: true },
      }) : [];
      const rejectedMap = new Map(rejectionLogs.map((l) => [l.entityId, l]));
      const userIds = Array.from(new Set([
        ...versions.map((v) => v.makerId),
        ...versions.map((v) => v.approval?.checkerId).filter((v): v is string => Boolean(v)),
        ...rejectionLogs.map((l) => l.userId).filter((v): v is string => Boolean(v)),
      ]));
      const users = userIds.length > 0 ? await prisma.user.findMany({
        where: { tenantId: actor.tenantId, appType: NIDHI_APP_TYPE, id: { in: userIds } },
        select: { id: true, username: true },
      }) : [];
      const userMap = new Map(users.map((u) => [u.id, u.username]));
      return {
        filename: `nidhi-policy-versions-${asOf}.csv`,
        csv: formatCsvRows(
          ['versionCode', 'legalEntityRef', 'legalRegime', 'appliesFrom', 'appliesUntil', 'status', 'maker', 'checker', 'approvedAt', 'evidenceHash', 'signedEvidenceHash'],
          versions.map((v) => {
            const rej = rejectedMap.get(v.id);
            const status = rej ? 'REJECTED' : v.appliesUntil <= now ? 'EXPIRED' : v.approval ? 'APPROVED' : 'PENDING';
            return [
              v.versionCode,
              v.legalEntityRef,
              v.legalRegime,
              v.appliesFrom.toISOString().slice(0, 10),
              v.appliesUntil.toISOString().slice(0, 10),
              status,
              userMap.get(v.makerId) ?? v.makerId,
              v.approval ? (userMap.get(v.approval.checkerId) ?? v.approval.checkerId) : (rej?.userId ? (userMap.get(rej.userId) ?? rej.userId) : '-'),
              v.approval?.approvedAt ? v.approval.approvedAt.toISOString().slice(0, 10) : '-',
              v.evidenceHash,
              v.approval?.signedEvidenceHash ?? '-',
            ];
          }),
        ),
      };
    }
    case 'POLICY_DECISIONS_REGISTER': {
      const decisions = await prisma.nidhiPolicyDecision.findMany({
        where: {
          ...scope,
          evaluatedAt: { lte: asOfEnd },
          OR: [{ decisionRef: { startsWith: 'nidhi-' } }, { decisionRef: { startsWith: 'ledger-' } }],
        },
        orderBy: [{ evaluatedAt: 'desc' }, { id: 'desc' }],
        take: 200,
        include: { financialEvent: { select: { id: true, kind: true, sourceRef: true, businessDate: true } } },
      });
      return {
        filename: `nidhi-policy-decisions-${asOf}.csv`,
        csv: formatCsvRows(
          ['decisionId', 'decisionRef', 'command', 'subjectRef', 'status', 'reason', 'factsRef', 'consumed', 'financialEventId', 'evaluatedAt'],
          decisions.map((d) => {
            const ev = (d.evaluation ?? {}) as { status?: string; reason?: string; factsRef?: string | null; facts?: { validUntil?: string } };
            const expired = ev.status === 'ALLOW' && ev.facts?.validUntil && new Date(ev.facts.validUntil) <= now;
            return [
              d.id,
              d.decisionRef,
              d.command,
              d.subjectRef,
              expired ? 'EXPIRED' : (ev.status ?? 'UNKNOWN'),
              ev.reason ?? '-',
              ev.factsRef ?? '-',
              d.financialEvent ? 'YES' : 'NO',
              d.financialEvent?.id ?? '-',
              d.evaluatedAt.toISOString(),
            ];
          }),
        ),
      };
    }
    default:
      throw new Error('NIDHI_REPORT_NOT_FOUND');
  }
}
