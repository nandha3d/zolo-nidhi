ALTER TABLE `nidhi_loan_economic_revisions`
  ADD UNIQUE INDEX `nidhi_loan_economic_cutoff_key` (`loan_id`, `effective_date`);

ALTER TABLE `nidhi_loan_economic_revisions`
  DROP INDEX `nidhi_loan_economic_loan_key`;
