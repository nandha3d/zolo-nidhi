CREATE TABLE `nidhi_claim_tax_reallocations` (
  `id` VARCHAR(128) NOT NULL,
  `tenant_id` VARCHAR(191) NOT NULL,
  `app_type` VARCHAR(32) NOT NULL,
  `branch_id` VARCHAR(191) NOT NULL,
  `settlement_id` VARCHAR(128) NOT NULL,
  `tax_event_id` VARCHAR(128) NOT NULL,
  `approved_source_id` VARCHAR(128) NULL,
  `tax_year_code` VARCHAR(32) NOT NULL,
  `request_key` VARCHAR(128) NOT NULL,
  `declaration_id` VARCHAR(128) NOT NULL,
  `review_evidence_id` VARCHAR(128) NOT NULL,
  `snapshot` JSON NOT NULL,
  `snapshot_hash` CHAR(64) NOT NULL,
  `reason` VARCHAR(500) NOT NULL,
  `status` VARCHAR(16) NOT NULL DEFAULT 'PENDING',
  `maker_id` VARCHAR(191) NOT NULL,
  `checker_id` VARCHAR(191) NULL,
  `review_note` VARCHAR(500) NULL,
  `reviewed_at` DATETIME(3) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `nidhi_claim_tax_approved_source_key` (`approved_source_id`),
  UNIQUE INDEX `nidhi_claim_tax_request_key` (`tenant_id`, `app_type`, `branch_id`, `request_key`),
  INDEX `nidhi_claim_tax_year_idx` (`tenant_id`, `app_type`, `tax_year_code`, `status`),
  INDEX `nidhi_claim_tax_settlement_idx` (`tenant_id`, `app_type`, `branch_id`, `settlement_id`, `status`),
  CHECK (
    (`status` = 'PENDING' AND `approved_source_id` IS NULL AND `checker_id` IS NULL AND `reviewed_at` IS NULL) OR
    (`status` IN ('APPROVED','RETURNED') AND `checker_id` IS NOT NULL AND `checker_id` <> `maker_id` AND
      `reviewed_at` IS NOT NULL AND `review_note` IS NOT NULL AND
      ((`status` = 'APPROVED' AND `approved_source_id` IS NOT NULL AND `approved_source_id` = `tax_event_id`) OR
       (`status` = 'RETURNED' AND `approved_source_id` IS NULL)))
  )
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TRIGGER `nidhi_claim_tax_reallocation_no_update` BEFORE UPDATE ON `nidhi_claim_tax_reallocations`
FOR EACH ROW
BEGIN
  IF OLD.`status` <> 'PENDING' OR NEW.`status` NOT IN ('APPROVED','RETURNED') OR NOT (
       OLD.`id` <=> NEW.`id` AND OLD.`tenant_id` <=> NEW.`tenant_id` AND OLD.`app_type` <=> NEW.`app_type` AND
       OLD.`branch_id` <=> NEW.`branch_id` AND OLD.`settlement_id` <=> NEW.`settlement_id` AND
       OLD.`tax_event_id` <=> NEW.`tax_event_id` AND OLD.`tax_year_code` <=> NEW.`tax_year_code` AND
       OLD.`request_key` <=> NEW.`request_key` AND OLD.`declaration_id` <=> NEW.`declaration_id` AND
       OLD.`review_evidence_id` <=> NEW.`review_evidence_id` AND OLD.`snapshot` <=> NEW.`snapshot` AND
       OLD.`snapshot_hash` <=> NEW.`snapshot_hash` AND OLD.`reason` <=> NEW.`reason` AND
       OLD.`maker_id` <=> NEW.`maker_id` AND OLD.`created_at` <=> NEW.`created_at`
     ) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_CLAIM_TAX_REALLOCATION';
  END IF;
END;

CREATE TRIGGER `nidhi_claim_tax_reallocation_no_delete` BEFORE DELETE ON `nidhi_claim_tax_reallocations` FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_CLAIM_TAX_REALLOCATION';
