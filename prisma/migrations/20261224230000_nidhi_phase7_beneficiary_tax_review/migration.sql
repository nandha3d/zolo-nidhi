ALTER TABLE `nidhi_tax_taxable_events`
  ADD COLUMN `claim_settlement_id` VARCHAR(128) NULL,
  ADD INDEX `nidhi_tax_claim_settlement_idx` (`tenant_id`, `app_type`, `branch_id`, `claim_settlement_id`);

CREATE TABLE `nidhi_legacy_tax_reviews` (
  `id` VARCHAR(128) NOT NULL,
  `tenant_id` VARCHAR(191) NOT NULL,
  `app_type` VARCHAR(32) NOT NULL,
  `branch_id` VARCHAR(191) NOT NULL,
  `tax_event_id` VARCHAR(128) NOT NULL,
  `request_key` VARCHAR(128) NOT NULL,
  `financial_event_id` VARCHAR(128) NULL,
  `evidence_id` VARCHAR(128) NOT NULL,
  `snapshot_hash` CHAR(64) NOT NULL,
  `reason` VARCHAR(500) NOT NULL,
  `status` VARCHAR(16) NOT NULL DEFAULT 'PENDING',
  `maker_id` VARCHAR(191) NOT NULL,
  `checker_id` VARCHAR(191) NULL,
  `review_note` VARCHAR(500) NULL,
  `reviewed_at` DATETIME(3) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `nidhi_legacy_tax_review_request_key` (`tenant_id`, `app_type`, `branch_id`, `request_key`),
  INDEX `nidhi_legacy_tax_review_case_idx` (`tenant_id`, `app_type`, `branch_id`, `tax_event_id`, `status`),
  INDEX `nidhi_legacy_tax_review_posting_idx` (`tenant_id`, `app_type`, `financial_event_id`, `status`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TRIGGER `nidhi_legacy_tax_review_no_update` BEFORE UPDATE ON `nidhi_legacy_tax_reviews`
FOR EACH ROW
BEGIN
  IF OLD.`status` <> 'PENDING' OR NEW.`status` NOT IN ('APPROVED', 'HELD') OR
     NEW.`checker_id` IS NULL OR NEW.`checker_id` = OLD.`maker_id` OR NEW.`reviewed_at` IS NULL OR NOT (
       OLD.`id` <=> NEW.`id` AND OLD.`tenant_id` <=> NEW.`tenant_id` AND OLD.`app_type` <=> NEW.`app_type` AND
       OLD.`branch_id` <=> NEW.`branch_id` AND OLD.`tax_event_id` <=> NEW.`tax_event_id` AND
       OLD.`request_key` <=> NEW.`request_key` AND OLD.`financial_event_id` <=> NEW.`financial_event_id` AND
       OLD.`evidence_id` <=> NEW.`evidence_id` AND OLD.`snapshot_hash` <=> NEW.`snapshot_hash` AND
       OLD.`reason` <=> NEW.`reason` AND OLD.`maker_id` <=> NEW.`maker_id` AND OLD.`created_at` <=> NEW.`created_at`
     ) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_LEGACY_TAX_REVIEW';
  END IF;
END;

CREATE TRIGGER `nidhi_legacy_tax_review_no_delete` BEFORE DELETE ON `nidhi_legacy_tax_reviews` FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_LEGACY_TAX_REVIEW';
