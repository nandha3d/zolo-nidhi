-- Additive Loan V2 common payment/evidence, accrual recognition, penalty/fee obligation,
-- and cash policy reservation tables. Preserves all existing tables, hashes, and triggers.
-- MySQL 8.4 compatible (no IF NOT EXISTS on CREATE TRIGGER).

-- CreateTable
CREATE TABLE `nidhi_payment_intents` (
    `id` VARCHAR(128) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `app_type` VARCHAR(32) NOT NULL,
    `branch_id` VARCHAR(191) NOT NULL,
    `member_profile_id` VARCHAR(128) NOT NULL,
    `loan_id` VARCHAR(191) NOT NULL,
    `operation` VARCHAR(32) NOT NULL,
    `channel` VARCHAR(32) NOT NULL,
    `initiator_id` VARCHAR(191) NOT NULL,
    `currency` VARCHAR(12) NOT NULL DEFAULT 'INR',
    `amount` DECIMAL(18, 2) NOT NULL,
    `value_date` DATE NOT NULL,
    `evidence_kind` VARCHAR(32) NULL,
    `evidence_ref` VARCHAR(191) NULL,
    `evidence_state` VARCHAR(24) NOT NULL DEFAULT 'PENDING',
    `quote_hash` CHAR(64) NOT NULL,
    `policy_version_id` VARCHAR(128) NULL,
    `matrix_hash` CHAR(64) NOT NULL,
    `contract_hash` CHAR(64) NOT NULL,
    `last_effective_sequence` INTEGER NOT NULL DEFAULT 0,
    `expires_at` DATETIME(3) NULL,
    `idempotency_key` VARCHAR(128) NOT NULL,
    `request_hash` CHAR(64) NOT NULL,
    `decision_id` VARCHAR(191) NULL,
    `approval_state` VARCHAR(24) NOT NULL DEFAULT 'QUOTED',
    `settlement_state` VARCHAR(24) NOT NULL DEFAULT 'UNSETTLED',
    `financial_event_id` VARCHAR(191) NULL,
    `journal_entry_id` VARCHAR(191) NULL,
    `cash_entry_id` VARCHAR(191) NULL,
    `bank_line_id` VARCHAR(191) NULL,
    `cheque_instrument_id` VARCHAR(128) NULL,
    `receipt_id` VARCHAR(128) NULL,
    `reversing_event_id` VARCHAR(191) NULL,
    `allocation_json` JSON NOT NULL,
    `metadata_json` JSON NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `nidhi_pay_intent_decision_key`(`decision_id`),
    UNIQUE INDEX `nidhi_pay_intent_event_key`(`financial_event_id`),
    UNIQUE INDEX `nidhi_pay_intent_bank_line_key`(`bank_line_id`),
    UNIQUE INDEX `nidhi_pay_intent_rev_event_key`(`reversing_event_id`),
    UNIQUE INDEX `nidhi_pay_intent_idem_key`(`tenant_id`, `app_type`, `idempotency_key`),
    INDEX `nidhi_pay_intent_loan_idx`(`tenant_id`, `app_type`, `branch_id`, `loan_id`, `settlement_state`),
    INDEX `nidhi_pay_intent_approval_idx`(`tenant_id`, `app_type`, `branch_id`, `approval_state`, `expires_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `nidhi_payment_evidence` (
    `id` VARCHAR(128) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `app_type` VARCHAR(32) NOT NULL,
    `branch_id` VARCHAR(191) NOT NULL,
    `channel` VARCHAR(32) NOT NULL,
    `provider_ref` VARCHAR(191) NOT NULL,
    `direction` VARCHAR(16) NOT NULL,
    `value_date` DATE NOT NULL,
    `amount` DECIMAL(18, 2) NOT NULL,
    `bank_account_id` VARCHAR(191) NULL,
    `bank_line_id` VARCHAR(191) NULL,
    `cheque_instrument_id` VARCHAR(128) NULL,
    `webhook_event_id` VARCHAR(128) NULL,
    `state` VARCHAR(24) NOT NULL DEFAULT 'PENDING',
    `payload_digest` CHAR(64) NOT NULL,
    `consumed_by_event_id` VARCHAR(191) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `nidhi_pay_ev_consumed_key`(`consumed_by_event_id`),
    UNIQUE INDEX `nidhi_pay_ev_provider_key`(`tenant_id`, `app_type`, `channel`, `provider_ref`),
    INDEX `nidhi_pay_ev_scope_state_idx`(`tenant_id`, `app_type`, `branch_id`, `state`, `value_date`),
    INDEX `nidhi_pay_ev_bank_line_idx`(`tenant_id`, `app_type`, `bank_line_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `nidhi_loan_interest_accruals` (
    `id` VARCHAR(128) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `app_type` VARCHAR(32) NOT NULL,
    `branch_id` VARCHAR(191) NOT NULL,
    `loan_id` VARCHAR(191) NOT NULL,
    `cutoff_date` DATE NOT NULL,
    `period_start` DATE NOT NULL,
    `period_end` DATE NOT NULL,
    `basis` VARCHAR(48) NOT NULL,
    `sequence` INTEGER NOT NULL,
    `cumulative_eligible` DECIMAL(18, 2) NOT NULL,
    `previously_recognized` DECIMAL(18, 2) NOT NULL,
    `delta_amount` DECIMAL(18, 2) NOT NULL,
    `calculation_trace_json` JSON NOT NULL,
    `event_id` VARCHAR(191) NULL,
    `supersedes_event_id` VARCHAR(191) NULL,
    `status` VARCHAR(24) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `nidhi_loan_accrual_event_key`(`event_id`),
    UNIQUE INDEX `nidhi_loan_accrual_seq_key`(`tenant_id`, `app_type`, `loan_id`, `cutoff_date`, `basis`, `sequence`),
    INDEX `nidhi_loan_accrual_loan_idx`(`tenant_id`, `app_type`, `branch_id`, `loan_id`, `cutoff_date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `nidhi_loan_charge_obligations` (
    `id` VARCHAR(128) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `app_type` VARCHAR(32) NOT NULL,
    `branch_id` VARCHAR(191) NOT NULL,
    `loan_id` VARCHAR(191) NOT NULL,
    `charge_kind` VARCHAR(24) NOT NULL,
    `source_rule_ref` VARCHAR(128) NOT NULL,
    `basis_amount` DECIMAL(18, 2) NOT NULL,
    `assessed_amount` DECIMAL(18, 2) NOT NULL,
    `paid_amount` DECIMAL(18, 2) NOT NULL DEFAULT 0.00,
    `waived_amount` DECIMAL(18, 2) NOT NULL DEFAULT 0.00,
    `reversed_amount` DECIMAL(18, 2) NOT NULL DEFAULT 0.00,
    `status` VARCHAR(24) NOT NULL DEFAULT 'ASSESSED',
    `version` INTEGER NOT NULL DEFAULT 1,
    `value_date` DATE NOT NULL,
    `assessment_event_id` VARCHAR(191) NULL,
    `waiver_decision_id` VARCHAR(191) NULL,
    `policy_decision_id` VARCHAR(191) NULL,
    `metadata_json` JSON NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `nidhi_loan_charge_assess_evt_key`(`assessment_event_id`),
    UNIQUE INDEX `nidhi_loan_charge_rule_key`(`tenant_id`, `app_type`, `loan_id`, `charge_kind`, `source_rule_ref`),
    INDEX `nidhi_loan_charge_loan_idx`(`tenant_id`, `app_type`, `branch_id`, `loan_id`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `nidhi_loan_charge_settlements` (
    `id` VARCHAR(128) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `app_type` VARCHAR(32) NOT NULL,
    `branch_id` VARCHAR(191) NOT NULL,
    `obligation_id` VARCHAR(128) NOT NULL,
    `event_id` VARCHAR(191) NULL,
    `receipt_id` VARCHAR(128) NULL,
    `action` VARCHAR(16) NOT NULL,
    `amount` DECIMAL(18, 2) NOT NULL,
    `idempotency_key` VARCHAR(128) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `nidhi_loan_charge_settle_idem_key`(`tenant_id`, `app_type`, `idempotency_key`),
    INDEX `nidhi_loan_charge_settle_obl_idx`(`tenant_id`, `app_type`, `obligation_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `nidhi_cash_policy_reservations` (
    `id` VARCHAR(128) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `app_type` VARCHAR(32) NOT NULL,
    `branch_id` VARCHAR(191) NOT NULL,
    `payer_key` CHAR(64) NOT NULL,
    `direction` VARCHAR(16) NOT NULL,
    `business_date` DATE NOT NULL,
    `window_key` VARCHAR(64) NOT NULL,
    `amount` DECIMAL(18, 2) NOT NULL,
    `channel` VARCHAR(32) NOT NULL,
    `intent_id` VARCHAR(128) NULL,
    `status` VARCHAR(24) NOT NULL DEFAULT 'RESERVED',
    `rule_version` VARCHAR(64) NOT NULL,
    `decision_ref` VARCHAR(191) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `nidhi_cash_res_intent_key`(`intent_id`),
    INDEX `nidhi_cash_res_window_idx`(`tenant_id`, `app_type`, `branch_id`, `payer_key`, `window_key`, `status`),
    INDEX `nidhi_cash_res_day_idx`(`tenant_id`, `app_type`, `branch_id`, `business_date`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `nidhi_payment_intents` ADD CONSTRAINT `nidhi_payment_intents_financial_event_id_fkey` FOREIGN KEY (`financial_event_id`) REFERENCES `nidhi_financial_events`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `nidhi_payment_intents` ADD CONSTRAINT `nidhi_payment_intents_reversing_event_id_fkey` FOREIGN KEY (`reversing_event_id`) REFERENCES `nidhi_financial_events`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `nidhi_payment_intents` ADD CONSTRAINT `nidhi_payment_intents_bank_line_id_fkey` FOREIGN KEY (`bank_line_id`) REFERENCES `bank_statement_lines`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `nidhi_payment_evidence` ADD CONSTRAINT `nidhi_payment_evidence_consumed_by_event_id_fkey` FOREIGN KEY (`consumed_by_event_id`) REFERENCES `nidhi_financial_events`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `nidhi_loan_interest_accruals` ADD CONSTRAINT `nidhi_loan_interest_accruals_event_id_fkey` FOREIGN KEY (`event_id`) REFERENCES `nidhi_financial_events`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `nidhi_loan_charge_obligations` ADD CONSTRAINT `nidhi_loan_charge_obligations_assessment_event_id_fkey` FOREIGN KEY (`assessment_event_id`) REFERENCES `nidhi_financial_events`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `nidhi_loan_charge_settlements` ADD CONSTRAINT `nidhi_loan_charge_settlements_obligation_id_fkey` FOREIGN KEY (`obligation_id`) REFERENCES `nidhi_loan_charge_obligations`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Immutability & non-negative guardrails (MySQL 8.4).
ALTER TABLE `nidhi_loan_charge_obligations`
  ADD CONSTRAINT `nidhi_loan_charge_amounts_check` CHECK (
    `basis_amount` >= 0 AND `assessed_amount` >= 0 AND
    `paid_amount` >= 0 AND `waived_amount` >= 0 AND `reversed_amount` >= 0 AND
    (`paid_amount` + `waived_amount` + `reversed_amount`) <= `assessed_amount`
  );

CREATE TRIGGER `nidhi_pay_intent_no_delete` BEFORE DELETE ON `nidhi_payment_intents` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_PAYMENT_INTENT';

CREATE TRIGGER `nidhi_pay_intent_freeze_posted` BEFORE UPDATE ON `nidhi_payment_intents` FOR EACH ROW
BEGIN
  IF NOT (
    OLD.`id` <=> NEW.`id` AND OLD.`tenant_id` <=> NEW.`tenant_id` AND
    OLD.`app_type` <=> NEW.`app_type` AND OLD.`branch_id` <=> NEW.`branch_id` AND
    OLD.`member_profile_id` <=> NEW.`member_profile_id` AND OLD.`loan_id` <=> NEW.`loan_id` AND
    OLD.`operation` <=> NEW.`operation` AND OLD.`channel` <=> NEW.`channel` AND
    OLD.`initiator_id` <=> NEW.`initiator_id` AND OLD.`currency` <=> NEW.`currency` AND
    OLD.`amount` <=> NEW.`amount` AND OLD.`value_date` <=> NEW.`value_date` AND
    OLD.`quote_hash` <=> NEW.`quote_hash` AND OLD.`matrix_hash` <=> NEW.`matrix_hash` AND
    OLD.`contract_hash` <=> NEW.`contract_hash` AND OLD.`idempotency_key` <=> NEW.`idempotency_key` AND
    OLD.`request_hash` <=> NEW.`request_hash` AND OLD.`last_effective_sequence` <=> NEW.`last_effective_sequence` AND
    OLD.`created_at` <=> NEW.`created_at`
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_PAYMENT_INTENT';
  END IF;
  IF OLD.`settlement_state` = 'POSTED' AND NOT (
    OLD.`approval_state` <=> NEW.`approval_state` AND OLD.`decision_id` <=> NEW.`decision_id` AND
    OLD.`financial_event_id` <=> NEW.`financial_event_id` AND OLD.`journal_entry_id` <=> NEW.`journal_entry_id` AND
    OLD.`cash_entry_id` <=> NEW.`cash_entry_id` AND OLD.`bank_line_id` <=> NEW.`bank_line_id` AND
    OLD.`cheque_instrument_id` <=> NEW.`cheque_instrument_id` AND OLD.`receipt_id` <=> NEW.`receipt_id` AND
    OLD.`allocation_json` <=> NEW.`allocation_json` AND OLD.`evidence_kind` <=> NEW.`evidence_kind` AND
    OLD.`evidence_ref` <=> NEW.`evidence_ref` AND
    NEW.`settlement_state` IN ('POSTED', 'REVERSED') AND
    (NEW.`settlement_state` <> 'REVERSED' OR NEW.`reversing_event_id` IS NOT NULL)
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_PAYMENT_INTENT';
  END IF;
  IF OLD.`settlement_state` = 'REVERSED' AND NOT (
    OLD.`approval_state` <=> NEW.`approval_state` AND OLD.`settlement_state` <=> NEW.`settlement_state` AND
    OLD.`evidence_state` <=> NEW.`evidence_state` AND OLD.`decision_id` <=> NEW.`decision_id` AND
    OLD.`financial_event_id` <=> NEW.`financial_event_id` AND OLD.`journal_entry_id` <=> NEW.`journal_entry_id` AND
    OLD.`cash_entry_id` <=> NEW.`cash_entry_id` AND OLD.`bank_line_id` <=> NEW.`bank_line_id` AND
    OLD.`cheque_instrument_id` <=> NEW.`cheque_instrument_id` AND OLD.`receipt_id` <=> NEW.`receipt_id` AND
    OLD.`reversing_event_id` <=> NEW.`reversing_event_id` AND OLD.`allocation_json` <=> NEW.`allocation_json`
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_PAYMENT_INTENT';
  END IF;
END;

CREATE TRIGGER `nidhi_pay_ev_no_delete` BEFORE DELETE ON `nidhi_payment_evidence` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_PAYMENT_EVIDENCE';

CREATE TRIGGER `nidhi_pay_ev_freeze_consumed` BEFORE UPDATE ON `nidhi_payment_evidence` FOR EACH ROW
BEGIN
  IF NOT (
    OLD.`id` <=> NEW.`id` AND OLD.`tenant_id` <=> NEW.`tenant_id` AND
    OLD.`app_type` <=> NEW.`app_type` AND OLD.`branch_id` <=> NEW.`branch_id` AND
    OLD.`channel` <=> NEW.`channel` AND OLD.`provider_ref` <=> NEW.`provider_ref` AND
    OLD.`direction` <=> NEW.`direction` AND OLD.`value_date` <=> NEW.`value_date` AND
    OLD.`amount` <=> NEW.`amount` AND OLD.`payload_digest` <=> NEW.`payload_digest` AND
    OLD.`created_at` <=> NEW.`created_at`
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_PAYMENT_EVIDENCE';
  END IF;
  IF OLD.`consumed_by_event_id` IS NOT NULL AND NOT (
    OLD.`consumed_by_event_id` <=> NEW.`consumed_by_event_id` AND
    OLD.`bank_account_id` <=> NEW.`bank_account_id` AND
    OLD.`bank_line_id` <=> NEW.`bank_line_id` AND
    OLD.`cheque_instrument_id` <=> NEW.`cheque_instrument_id` AND
    OLD.`webhook_event_id` <=> NEW.`webhook_event_id` AND
    NEW.`state` IN ('VERIFIED', 'RETURNED')
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_PAYMENT_EVIDENCE';
  END IF;
END;

CREATE TRIGGER `nidhi_loan_accrual_no_delete` BEFORE DELETE ON `nidhi_loan_interest_accruals` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_LOAN_ACCRUAL';

CREATE TRIGGER `nidhi_loan_accrual_no_update_posted` BEFORE UPDATE ON `nidhi_loan_interest_accruals` FOR EACH ROW
BEGIN
  IF OLD.`event_id` IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_LOAN_ACCRUAL';
  END IF;
END;

CREATE TRIGGER `nidhi_loan_charge_no_delete` BEFORE DELETE ON `nidhi_loan_charge_obligations` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_LOAN_CHARGE';

CREATE TRIGGER `nidhi_loan_charge_freeze_identity` BEFORE UPDATE ON `nidhi_loan_charge_obligations` FOR EACH ROW
BEGIN
  IF NOT (
    OLD.`id` <=> NEW.`id` AND OLD.`tenant_id` <=> NEW.`tenant_id` AND
    OLD.`app_type` <=> NEW.`app_type` AND OLD.`branch_id` <=> NEW.`branch_id` AND
    OLD.`loan_id` <=> NEW.`loan_id` AND OLD.`charge_kind` <=> NEW.`charge_kind` AND
    OLD.`source_rule_ref` <=> NEW.`source_rule_ref` AND OLD.`basis_amount` <=> NEW.`basis_amount` AND
    OLD.`assessed_amount` <=> NEW.`assessed_amount` AND OLD.`value_date` <=> NEW.`value_date` AND
    OLD.`created_at` <=> NEW.`created_at` AND
    (OLD.`assessment_event_id` IS NULL OR OLD.`assessment_event_id` <=> NEW.`assessment_event_id`)
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_LOAN_CHARGE';
  END IF;
END;

CREATE TRIGGER `nidhi_loan_charge_settle_no_update` BEFORE UPDATE ON `nidhi_loan_charge_settlements` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_LOAN_CHARGE_SETTLEMENT';

CREATE TRIGGER `nidhi_loan_charge_settle_no_delete` BEFORE DELETE ON `nidhi_loan_charge_settlements` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_LOAN_CHARGE_SETTLEMENT';

CREATE TRIGGER `nidhi_cash_res_no_delete` BEFORE DELETE ON `nidhi_cash_policy_reservations` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_CASH_RESERVATION';

CREATE TRIGGER `nidhi_cash_res_transition` BEFORE UPDATE ON `nidhi_cash_policy_reservations` FOR EACH ROW
BEGIN
  IF NOT (
    OLD.`id` <=> NEW.`id` AND OLD.`tenant_id` <=> NEW.`tenant_id` AND
    OLD.`app_type` <=> NEW.`app_type` AND OLD.`branch_id` <=> NEW.`branch_id` AND
    OLD.`payer_key` <=> NEW.`payer_key` AND OLD.`direction` <=> NEW.`direction` AND
    OLD.`business_date` <=> NEW.`business_date` AND OLD.`window_key` <=> NEW.`window_key` AND
    OLD.`amount` <=> NEW.`amount` AND OLD.`channel` <=> NEW.`channel` AND
    OLD.`rule_version` <=> NEW.`rule_version` AND OLD.`decision_ref` <=> NEW.`decision_ref` AND
    OLD.`created_at` <=> NEW.`created_at` AND
    (OLD.`status` = 'RESERVED' OR OLD.`status` <=> NEW.`status`)
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_NIDHI_CASH_RESERVATION';
  END IF;
END;
