-- Additive nullable draft terms; V1 rows and monetary fields are untouched.
ALTER TABLE `nidhi_loan_scheme_versions` ADD COLUMN `calculation_terms_json` JSON NULL;

-- Unapproved company closure chart retained separately from executable schedule.
ALTER TABLE `nidhi_closure_policies` ADD COLUMN `proposal_chart_json` JSON NULL;
