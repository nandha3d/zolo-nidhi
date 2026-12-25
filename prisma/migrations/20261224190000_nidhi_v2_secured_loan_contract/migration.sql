ALTER TABLE `nidhi_secured_loans`
  ADD COLUMN `scheme_version_id` VARCHAR(128) NULL,
  ADD COLUMN `v2_contract` JSON NULL,
  ADD CONSTRAINT `nidhi_secured_loans_scheme_version_id_fkey`
    FOREIGN KEY (`scheme_version_id`) REFERENCES `nidhi_loan_scheme_versions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TRIGGER `nidhi_secured_loan_v2_contract_immutable` BEFORE UPDATE ON `nidhi_secured_loans` FOR EACH ROW
BEGIN
  IF NOT (OLD.`v2_contract` <=> NEW.`v2_contract` AND OLD.`scheme_version_id` <=> NEW.`scheme_version_id`)
    OR (OLD.`v2_contract` IS NOT NULL AND NOT (
      OLD.`quote_hash` <=> NEW.`quote_hash` AND OLD.`tenant_id` <=> NEW.`tenant_id` AND
      OLD.`app_type` <=> NEW.`app_type` AND OLD.`branch_id` <=> NEW.`branch_id` AND
      OLD.`loan_id` <=> NEW.`loan_id` AND OLD.`member_profile_id` <=> NEW.`member_profile_id` AND
      OLD.`lending_terms_id` <=> NEW.`lending_terms_id` AND OLD.`collateral_class` <=> NEW.`collateral_class` AND
      OLD.`collateral_id` <=> NEW.`collateral_id` AND OLD.`sanction_decision_id` <=> NEW.`sanction_decision_id` AND
      OLD.`deposit_account_id` <=> NEW.`deposit_account_id` AND OLD.`reservation_id` <=> NEW.`reservation_id` AND
      OLD.`gold_collateral_id` <=> NEW.`gold_collateral_id` AND OLD.`property_collateral_id` <=> NEW.`property_collateral_id`
    )) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_V2_LOAN_CONTRACT';
  END IF;
END;
