-- Additive shareholder register, Rule 8(4) inception snapshots, joint holders,
-- certificate delivery tracking, review-only corporate actions, meetings, and filings.

ALTER TABLE `nidhi_share_certificates`
  ADD COLUMN `delivery_due_date` DATE NULL,
  ADD COLUMN `delivered_at` DATETIME(3) NULL,
  ADD COLUMN `dispatch_evidence_hash` CHAR(64) NULL;

CREATE TABLE `nidhi_share_restriction_snapshots` (
  `id` VARCHAR(128) NOT NULL,
  `tenant_id` VARCHAR(191) NOT NULL,
  `app_type` VARCHAR(32) NOT NULL,
  `branch_id` VARCHAR(191) NOT NULL,
  `member_profile_id` VARCHAR(128) NOT NULL,
  `obligation_type` VARCHAR(16) NOT NULL,
  `obligation_id` VARCHAR(128) NOT NULL,
  `inception_date` DATE NOT NULL,
  `inception_shares` INTEGER NOT NULL,
  `minimum_shares` INTEGER NOT NULL,
  `share_terms_id` VARCHAR(128) NULL,
  `provenance` VARCHAR(24) NOT NULL DEFAULT 'ORIGINATION',
  `status` VARCHAR(16) NOT NULL DEFAULT 'ACTIVE',
  `released_at` DATETIME(3) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  UNIQUE INDEX `nidhi_share_restriction_obl_key`(`tenant_id`, `app_type`, `obligation_type`, `obligation_id`),
  INDEX `nidhi_share_restriction_member_idx`(`tenant_id`, `app_type`, `member_profile_id`, `status`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `nidhi_share_joint_holders` (
  `id` VARCHAR(128) NOT NULL,
  `tenant_id` VARCHAR(191) NOT NULL,
  `app_type` VARCHAR(32) NOT NULL,
  `branch_id` VARCHAR(191) NOT NULL,
  `folio_member_profile_id` VARCHAR(128) NOT NULL,
  `joint_member_profile_id` VARCHAR(128) NOT NULL,
  `holder_order` INTEGER NOT NULL,
  `effective_from` DATE NOT NULL,
  `ended_at` DATETIME(3) NULL,
  `approval_id` VARCHAR(128) NOT NULL,
  `evidence_hash` CHAR(64) NOT NULL,
  `maker_id` VARCHAR(191) NOT NULL,
  `checker_id` VARCHAR(191) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  UNIQUE INDEX `nidhi_share_joint_holders_approval_id_key`(`approval_id`),
  INDEX `nidhi_share_joint_folio_idx`(`tenant_id`, `app_type`, `folio_member_profile_id`, `holder_order`),
  INDEX `nidhi_share_joint_member_idx`(`tenant_id`, `app_type`, `joint_member_profile_id`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `nidhi_corporate_actions` (
  `id` VARCHAR(128) NOT NULL,
  `tenant_id` VARCHAR(191) NOT NULL,
  `app_type` VARCHAR(32) NOT NULL,
  `branch_id` VARCHAR(191) NOT NULL,
  `kind` VARCHAR(32) NOT NULL,
  `status` VARCHAR(24) NOT NULL DEFAULT 'DRAFT',
  `idempotency_key` VARCHAR(128) NOT NULL,
  `request_digest` CHAR(64) NOT NULL,
  `revision` INTEGER NOT NULL DEFAULT 1,
  `record_date` DATE NULL,
  `effective_date` DATE NULL,
  `payload` JSON NOT NULL,
  `quote_snapshot` JSON NOT NULL,
  `maker_id` VARCHAR(191) NOT NULL,
  `review_requested_at` DATETIME(3) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,

  UNIQUE INDEX `nidhi_corp_action_idem_key`(`tenant_id`, `app_type`, `idempotency_key`),
  INDEX `nidhi_corp_action_status_idx`(`tenant_id`, `app_type`, `branch_id`, `kind`, `status`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `nidhi_corporate_meetings` (
  `id` VARCHAR(128) NOT NULL,
  `tenant_id` VARCHAR(191) NOT NULL,
  `app_type` VARCHAR(32) NOT NULL,
  `branch_id` VARCHAR(191) NOT NULL,
  `meeting_type` VARCHAR(16) NOT NULL,
  `title` VARCHAR(191) NOT NULL,
  `meeting_date` DATE NOT NULL,
  `notice_date` DATE NULL,
  `quorum_required` INTEGER NOT NULL,
  `attendees_present` INTEGER NULL,
  `notice_evidence_hash` CHAR(64) NULL,
  `minutes_evidence_hash` CHAR(64) NULL,
  `status` VARCHAR(24) NOT NULL DEFAULT 'DRAFT',
  `maker_id` VARCHAR(191) NOT NULL,
  `certified_by_id` VARCHAR(191) NULL,
  `certified_at` DATETIME(3) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,

  INDEX `nidhi_corp_meeting_date_idx`(`tenant_id`, `app_type`, `branch_id`, `meeting_date`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `nidhi_filing_obligations` (
  `id` VARCHAR(128) NOT NULL,
  `tenant_id` VARCHAR(191) NOT NULL,
  `app_type` VARCHAR(32) NOT NULL,
  `branch_id` VARCHAR(191) NOT NULL,
  `source_type` VARCHAR(24) NOT NULL,
  `source_id` VARCHAR(128) NOT NULL,
  `form_candidate` VARCHAR(16) NOT NULL,
  `due_date` DATE NULL,
  `status` VARCHAR(24) NOT NULL DEFAULT 'PENDING_CS_REVIEW',
  `acknowledgement_ref` VARCHAR(128) NULL,
  `evidence_hash` CHAR(64) NULL,
  `attached_by_id` VARCHAR(191) NULL,
  `verified_by_id` VARCHAR(191) NULL,
  `verified_at` DATETIME(3) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,

  INDEX `nidhi_filing_obl_status_idx`(`tenant_id`, `app_type`, `branch_id`, `status`),
  INDEX `nidhi_filing_obl_source_idx`(`tenant_id`, `app_type`, `source_type`, `source_id`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
