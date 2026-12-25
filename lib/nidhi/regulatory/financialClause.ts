import type { Prisma } from '@prisma/client';
import { nidhiEvidenceHash } from '../approvalIntent';
import type { NidhiPolicyActor } from '../policyStore';
import { parseBusinessDateUtc, resolveEffectivePolicyContextInTx } from './effectiveContext';

/** No starter-catalogue fallback supplies settlement authority for V2. */
export async function resolveReviewedFinancialClause(
  tx: Prisma.TransactionClient,
  actor: Pick<NidhiPolicyActor, 'tenantId' | 'appType'>,
  valueDate: string,
  policyVersionId: string | null,
  rule: { clauseCode: string; handlerKey: string; command: string },
) {
  const scope = { tenantId: actor.tenantId, appType: actor.appType };
  const context = await resolveEffectivePolicyContextInTx(tx, scope, { valueDate, mode: 'PROFESSIONAL' });
  const { policy, bundle, applicabilityProfile } = context;
  if (context.operationalEligibility !== 'ELIGIBLE_PROFESSIONAL' || !policy ||
      context.reasonCodes.includes('SOURCE_ARCHIVE_PENDING') ||
      (policyVersionId !== null && policy.id !== policyVersionId) ||
      !bundle || !applicabilityProfile?.cohort || !Array.isArray(bundle.clauseRevisionIdsJson)) return null;
  const date = parseBusinessDateUtc(valueDate);
  const [matchingBundles, reviewedProfile] = await Promise.all([
    tx.nidhiRegulatoryBundle.findMany({
      where: { ...scope, legalRegime: policy.legalRegime, reviewStatus: 'PUBLISHED_PROFESSIONAL',
        effectiveFrom: { lte: date }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: date } }],
        publishedAt: { lte: new Date(context.knowledgeAt) } },
      select: { id: true },
      take: 2,
    }),
    tx.nidhiCompanyApplicabilityProfile.findFirst({
      where: { ...scope, id: applicabilityProfile.id, isSyntheticTraining: false },
      select: { makerId: true, checkerId: true },
    }),
  ]);
  if (matchingBundles.length !== 1 || matchingBundles[0].id !== bundle.id ||
      !reviewedProfile?.checkerId || reviewedProfile.checkerId === reviewedProfile.makerId) return null;
  const clauses = await tx.nidhiStatutoryClauseRevision.findMany({
    where: {
      ...scope, id: { in: bundle.clauseRevisionIdsJson.filter((id): id is string => typeof id === 'string') },
      clauseCode: rule.clauseCode, handlerKey: rule.handlerKey,
      controlClass: 'STATUTORY_RULE', reviewStatus: 'PROFESSIONALLY_REVIEWED',
      effectiveFrom: { lte: date }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: date } }],
    },
    take: 2,
  });
  const clause = clauses[0];
  if (clauses.length !== 1 || !clause.sourceArtifactId || !clause.reviewerId || clause.reviewerId === clause.curatorId ||
      !Array.isArray(clause.commandsJson) || !clause.commandsJson.includes(rule.command) ||
      !Array.isArray(clause.applicableCohortsJson) || !clause.applicableCohortsJson.includes(applicabilityProfile.cohort)) return null;
  const source = await tx.nidhiRegulatorySourceArtifact.findFirst({
    where: { ...scope, id: clause.sourceArtifactId, verificationState: 'ARCHIVED_BYTES_VERIFIED', reviewState: 'PROFESSIONALLY_REVIEWED' },
    select: { id: true, checksumSha256: true, curatorId: true, reviewerId: true },
  });
  if (!source?.reviewerId || source.reviewerId === source.curatorId ||
      !nidhiEvidenceHash.safeParse(source.checksumSha256).success) return null;
  return {
    parameters: clause.parametersJson,
    evidence: { bundleId: bundle.id, bundleDigest: bundle.bundleDigest, profileId: applicabilityProfile.id,
      policyDigest: policy.canonicalDigest, clauseRevisionId: clause.id, parameterDigest: clause.parameterDigest,
      sourceId: source.id, sourceDigest: source.checksumSha256 },
  };
}
