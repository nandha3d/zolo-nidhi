CREATE TABLE `nidhi_deposit_death_claims` (
  `id` VARCHAR(128) NOT NULL,
  `tenant_id` VARCHAR(191) NOT NULL,
  `app_type` VARCHAR(32) NOT NULL,
  `branch_id` VARCHAR(191) NOT NULL,
  `account_id` VARCHAR(128) NOT NULL,
  `request_key` VARCHAR(128) NOT NULL,
  `proof` JSON NOT NULL,
  `proof_hash` CHAR(64) NOT NULL,
  `status` VARCHAR(24) NOT NULL DEFAULT 'PENDING',
  `maker_id` VARCHAR(191) NOT NULL,
  `checker_id` VARCHAR(191) NULL,
  `reviewed_at` DATETIME(3) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `nidhi_deposit_death_claim_scope_key` (`tenant_id`, `app_type`, `branch_id`, `account_id`, `id`),
  UNIQUE INDEX `nidhi_deposit_death_claim_request_key` (`tenant_id`, `app_type`, `branch_id`, `account_id`, `request_key`),
  CONSTRAINT `nidhi_deposit_death_claim_account_fk` FOREIGN KEY (`tenant_id`, `app_type`, `branch_id`, `account_id`)
    REFERENCES `nidhi_deposit_accounts` (`tenant_id`, `app_type`, `branch_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `nidhi_deposit_death_claim_valid_status` CHECK (
    (`status` = 'PENDING' AND `checker_id` IS NULL AND `reviewed_at` IS NULL)
    OR (`status` IN ('APPROVED', 'REJECTED') AND `checker_id` IS NOT NULL AND `checker_id` <> `maker_id` AND `reviewed_at` IS NOT NULL)
  )
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `nidhi_deposit_settlements`
  ADD COLUMN `death_claim_id` VARCHAR(128) NULL,
  ADD INDEX `nidhi_deposit_settlement_death_claim_idx` (`tenant_id`, `app_type`, `branch_id`, `account_id`, `death_claim_id`),
  ADD CONSTRAINT `nidhi_deposit_settlement_death_claim_fk`
    FOREIGN KEY (`tenant_id`, `app_type`, `branch_id`, `account_id`, `death_claim_id`)
      REFERENCES `nidhi_deposit_death_claims` (`tenant_id`, `app_type`, `branch_id`, `account_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TRIGGER `nidhi_death_claim_immutable` BEFORE UPDATE ON `nidhi_deposit_death_claims` FOR EACH ROW
BEGIN
  IF OLD.`status` <> 'PENDING' OR NOT (
    OLD.`id` <=> NEW.`id` AND OLD.`tenant_id` <=> NEW.`tenant_id` AND OLD.`app_type` <=> NEW.`app_type` AND
    OLD.`branch_id` <=> NEW.`branch_id` AND OLD.`account_id` <=> NEW.`account_id` AND OLD.`request_key` <=> NEW.`request_key` AND
    OLD.`proof` <=> NEW.`proof` AND OLD.`proof_hash` <=> NEW.`proof_hash` AND OLD.`maker_id` <=> NEW.`maker_id` AND
    OLD.`created_at` <=> NEW.`created_at`
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_V2_DEATH_CLAIM';
  END IF;
END;

CREATE TRIGGER `nidhi_death_claim_no_delete` BEFORE DELETE ON `nidhi_deposit_death_claims` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_V2_DEATH_CLAIM';

CREATE TRIGGER `nidhi_settlement_death_claim_immutable` BEFORE UPDATE ON `nidhi_deposit_settlements` FOR EACH ROW
BEGIN
  IF NOT (OLD.`death_claim_id` <=> NEW.`death_claim_id`)
    OR (OLD.`death_claim_id` IS NOT NULL AND NOT (OLD.`quote_hash` <=> NEW.`quote_hash` AND OLD.`settlement_type` <=> NEW.`settlement_type`)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_V2_DEATH_CLAIM_BINDING';
  END IF;
END;
