CREATE TABLE `nidhi_loan_economic_revisions` (
  `id` VARCHAR(128) NOT NULL,
  `tenant_id` VARCHAR(191) NOT NULL,
  `app_type` VARCHAR(32) NOT NULL,
  `branch_id` VARCHAR(191) NOT NULL,
  `loan_id` VARCHAR(191) NOT NULL,
  `approval_id` VARCHAR(191) NOT NULL,
  `effective_date` DATE NOT NULL,
  `original_hash` CHAR(64) NOT NULL,
  `replacement_hash` CHAR(64) NOT NULL,
  `intent_hash` CHAR(64) NOT NULL,
  `snapshot` JSON NOT NULL,
  `maker_id` VARCHAR(191) NOT NULL,
  `checker_id` VARCHAR(191) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `nidhi_loan_economic_loan_key` (`loan_id`),
  UNIQUE INDEX `nidhi_loan_economic_approval_key` (`approval_id`),
  INDEX `nidhi_loan_economic_scope_idx` (`tenant_id`, `app_type`, `branch_id`, `effective_date`),
  CONSTRAINT `nidhi_loan_economic_loan_fk` FOREIGN KEY (`loan_id`) REFERENCES `loans` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `nidhi_loan_economic_approval_fk` FOREIGN KEY (`approval_id`) REFERENCES `accounting_approvals` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `nidhi_loan_economic_independent_review` CHECK (`maker_id` <> `checker_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TRIGGER `nidhi_loan_economic_revision_no_update` BEFORE UPDATE ON `nidhi_loan_economic_revisions` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_LOAN_ECONOMIC_REVISION';

CREATE TRIGGER `nidhi_loan_economic_revision_no_delete` BEFORE DELETE ON `nidhi_loan_economic_revisions` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_LOAN_ECONOMIC_REVISION';
