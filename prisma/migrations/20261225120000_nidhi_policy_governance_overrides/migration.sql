CREATE TABLE `nidhi_statutory_overrides` (
  `id` VARCHAR(128) NOT NULL,
  `tenant_id` VARCHAR(191) NOT NULL,
  `app_type` VARCHAR(32) NOT NULL DEFAULT 'microlending',
  `branch_id` VARCHAR(191) NULL,
  `override_code` VARCHAR(96) NOT NULL,
  `version_number` INT NOT NULL DEFAULT 1,
  `supersedes_override_id` VARCHAR(128) NULL,
  `policy_category` VARCHAR(48) NOT NULL DEFAULT 'STATUTORY_RULE',
  `scope_type` VARCHAR(32) NOT NULL,
  `scope_target_ref` VARCHAR(191) NULL,
  `statutory_rule_code` VARCHAR(64) NOT NULL,
  `statutory_source_ref` VARCHAR(191) NOT NULL,
  `override_subject` VARCHAR(64) NOT NULL,
  `override_type` VARCHAR(48) NOT NULL,
  `original_statutory_value_json` JSON NOT NULL,
  `proposed_override_value_json` JSON NOT NULL,
  `reason` TEXT NOT NULL,
  `legal_regulatory_basis` TEXT NULL,
  `business_justification` TEXT NOT NULL,
  `financial_impact` TEXT NULL,
  `applicable_product_types_json` JSON NULL,
  `applicable_branches_json` JSON NULL,
  `effective_from` DATE NOT NULL,
  `effective_to` DATE NULL,
  `board_resolution_ref` VARCHAR(191) NULL,
  `delegated_authority_ref` VARCHAR(191) NULL,
  `authority_evidence_hash` CHAR(64) NULL,
  `required_reviews_json` JSON NOT NULL,
  `professional_reviews_json` JSON NOT NULL,
  `supporting_documents_json` JSON NULL,
  `workflow_status` VARCHAR(48) NOT NULL DEFAULT 'DRAFT',
  `compliance_status` VARCHAR(48) NOT NULL DEFAULT 'PENDING_COMPLIANCE_REVIEW',
  `simulation_eligible` BOOLEAN NOT NULL DEFAULT false,
  `live_transaction_eligible` BOOLEAN NOT NULL DEFAULT false,
  `initiator_id` VARCHAR(191) NOT NULL,
  `company_authority_approver_id` VARCHAR(191) NULL,
  `checker_approver_id` VARCHAR(191) NULL,
  `activated_by_id` VARCHAR(191) NULL,
  `revoked_by_id` VARCHAR(191) NULL,
  `canonical_digest` CHAR(64) NOT NULL,
  `rejection_reason` TEXT NULL,
  `revocation_reason` TEXT NULL,
  `submitted_at` DATETIME(3) NULL,
  `authority_approved_at` DATETIME(3) NULL,
  `checker_approved_at` DATETIME(3) NULL,
  `approved_at` DATETIME(3) NULL,
  `activated_at` DATETIME(3) NULL,
  `revoked_at` DATETIME(3) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `nidhi_stat_override_code_ver_key` (`tenant_id`, `app_type`, `override_code`, `version_number`),
  INDEX `nidhi_stat_override_wf_status_idx` (`tenant_id`, `app_type`, `workflow_status`),
  INDEX `nidhi_stat_override_rule_eff_idx` (`tenant_id`, `app_type`, `statutory_rule_code`, `effective_from`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TRIGGER `nidhi_stat_override_no_delete`
BEFORE DELETE ON `nidhi_statutory_overrides`
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_STATUTORY_OVERRIDE';

CREATE TRIGGER `nidhi_stat_override_immutable_approved`
BEFORE UPDATE ON `nidhi_statutory_overrides`
FOR EACH ROW
BEGIN
  IF OLD.`workflow_status` IN ('APPROVED', 'ACTIVE', 'EXPIRED', 'REVOKED', 'SUPERSEDED') AND NOT (
    OLD.`id` <=> NEW.`id` AND
    OLD.`tenant_id` <=> NEW.`tenant_id` AND
    OLD.`app_type` <=> NEW.`app_type` AND
    OLD.`override_code` <=> NEW.`override_code` AND
    OLD.`version_number` <=> NEW.`version_number` AND
    OLD.`statutory_rule_code` <=> NEW.`statutory_rule_code` AND
    OLD.`statutory_source_ref` <=> NEW.`statutory_source_ref` AND
    OLD.`override_subject` <=> NEW.`override_subject` AND
    OLD.`override_type` <=> NEW.`override_type` AND
    OLD.`original_statutory_value_json` <=> NEW.`original_statutory_value_json` AND
    OLD.`proposed_override_value_json` <=> NEW.`proposed_override_value_json` AND
    OLD.`initiator_id` <=> NEW.`initiator_id` AND
    OLD.`canonical_digest` <=> NEW.`canonical_digest`
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_STATUTORY_OVERRIDE';
  END IF;
END;
