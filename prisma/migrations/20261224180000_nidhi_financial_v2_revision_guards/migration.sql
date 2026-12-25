-- Existing rows and hashes are preserved. Freeze the V2 terms through retirement
-- and prevent adding a V2 payload to an already approved legacy revision.
CREATE TRIGGER `nidhi_loan_scheme_v2_terms_guard` BEFORE UPDATE ON `nidhi_loan_scheme_versions` FOR EACH ROW
BEGIN
  IF OLD.`approved_at` IS NOT NULL AND
    (OLD.`calculation_terms_json` IS NOT NULL OR NEW.`calculation_terms_json` IS NOT NULL OR
     OLD.`pricing_method` = 'REDUCING_BALANCE_V2' OR NEW.`pricing_method` = 'REDUCING_BALANCE_V2') AND NOT (
      OLD.`calculation_terms_json` <=> NEW.`calculation_terms_json` AND
      OLD.`pricing_method` <=> NEW.`pricing_method` AND OLD.`branch_id` <=> NEW.`branch_id` AND
      OLD.`name` <=> NEW.`name` AND OLD.`effective_from` <=> NEW.`effective_from` AND
      OLD.`effective_to` <=> NEW.`effective_to` AND OLD.`min_tenure_months` <=> NEW.`min_tenure_months` AND
      OLD.`max_tenure_months` <=> NEW.`max_tenure_months` AND
      OLD.`repayment_frequency` <=> NEW.`repayment_frequency` AND
      OLD.`allocation_order_json` <=> NEW.`allocation_order_json` AND
      OLD.`disclosure_template_id` <=> NEW.`disclosure_template_id` AND OLD.`evidence_hash` <=> NEW.`evidence_hash`
    ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_LOAN_SCHEME';
  END IF;
END;

CREATE TRIGGER `nidhi_closure_revision_evidence_guard` BEFORE UPDATE ON `nidhi_closure_policies` FOR EACH ROW
BEGIN
  IF OLD.`approved_at` IS NOT NULL AND NOT (
    OLD.`proposal_chart_json` <=> NEW.`proposal_chart_json` AND OLD.`branch_id` <=> NEW.`branch_id` AND
    OLD.`source_clause_ref` <=> NEW.`source_clause_ref` AND OLD.`month_convention` <=> NEW.`month_convention` AND
    OLD.`elapsed_rate_schedule_json` <=> NEW.`elapsed_rate_schedule_json` AND OLD.`evidence_hash` <=> NEW.`evidence_hash`
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_CLOSURE_POLICY';
  END IF;
END;
