/** Legal review catalog. Execution requires a future certified capability revision. */
export const nidhiCorporateActionCapabilities = [
  { kind: 'BONUS', titleKey: 'caBonusTitle', prerequisiteKey: 'caBonusPrerequisite', status: 'REVIEW_REQUIRED', requirement: 'CA-17' },
  { kind: 'SUBDIVISION', titleKey: 'caSubdivisionTitle', prerequisiteKey: 'caDenominationPrerequisite', status: 'REVIEW_REQUIRED', requirement: 'CA-18' },
  { kind: 'CONSOLIDATION', titleKey: 'caConsolidationTitle', prerequisiteKey: 'caConsolidationPrerequisite', status: 'REVIEW_REQUIRED', requirement: 'CA-19' },
  { kind: 'AUTHORIZED_CAPITAL', titleKey: 'caCapitalTitle', prerequisiteKey: 'caCapitalPrerequisite', status: 'REVIEW_REQUIRED', requirement: 'CA-20' },
  { kind: 'MEMBER_OFFER', titleKey: 'caMemberOfferTitle', prerequisiteKey: 'caMemberOfferPrerequisite', status: 'REVIEW_REQUIRED', requirement: 'CA-21' },
  { kind: 'PRIVATE_PLACEMENT', titleKey: 'caPlacementTitle', prerequisiteKey: 'caPlacementPrerequisite', status: 'REVIEW_REQUIRED', requirement: 'CA-22' },
  { kind: 'BUYBACK', titleKey: 'caBuybackTitle', prerequisiteKey: 'caBuybackPrerequisite', status: 'REVIEW_REQUIRED', requirement: 'CA-23' },
  { kind: 'REDUCTION', titleKey: 'caReductionTitle', prerequisiteKey: 'caReductionPrerequisite', status: 'REVIEW_REQUIRED', requirement: 'CA-24' },
  { kind: 'DEMAT', titleKey: 'caDematTitle', prerequisiteKey: 'caDematPrerequisite', status: 'REVIEW_REQUIRED', requirement: 'CA-25' },
  { kind: 'EXTERNAL_ENCUMBRANCE', titleKey: 'caEncumbranceTitle', prerequisiteKey: 'caEncumbrancePrerequisite', status: 'REVIEW_REQUIRED', requirement: 'CA-26' },
  { kind: 'CESSATION_PURCHASE', titleKey: 'caCessationTitle', prerequisiteKey: 'customerCessationPurchaseReviewNotice', status: 'REVIEW_REQUIRED', requirement: 'CA-09' },
  { kind: 'EQUITY_COLLATERAL', titleKey: 'caEquityLoanTitle', prerequisiteKey: 'caProhibitedPrerequisite', status: 'PROHIBITED', requirement: 'CA-11' },
  { kind: 'SECURITIES_TRADING', titleKey: 'caSecuritiesTitle', prerequisiteKey: 'caProhibitedPrerequisite', status: 'PROHIBITED', requirement: 'CA-11' },
  { kind: 'PREFERENCE_OR_DEBT', titleKey: 'caPreferenceDebtTitle', prerequisiteKey: 'caProhibitedPrerequisite', status: 'PROHIBITED', requirement: 'CA-11' },
] as const;

export type NidhiCorporateActionCapability = (typeof nidhiCorporateActionCapabilities)[number];

