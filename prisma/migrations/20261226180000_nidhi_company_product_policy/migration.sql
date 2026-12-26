CREATE TABLE nidhi_company_product_policies (
 id VARCHAR(128) NOT NULL PRIMARY KEY,
 tenant_id VARCHAR(191) NOT NULL, app_type VARCHAR(32) NOT NULL, branch_id VARCHAR(191) NOT NULL,
 product VARCHAR(8) NOT NULL, revision INT NOT NULL, stage VARCHAR(24) NOT NULL,
 maximum_rate DECIMAL(9,6) NOT NULL, minimum_months INT NOT NULL, maximum_months INT NOT NULL,
 evidence JSON NOT NULL, maker_id VARCHAR(191) NOT NULL, management_id VARCHAR(191), checker_id VARCHAR(191),
 reason VARCHAR(500) NOT NULL, review_note VARCHAR(500), submitted_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 endorsed_at DATETIME(3), decided_at DATETIME(3),
 UNIQUE INDEX nidhi_company_product_revision (tenant_id,app_type,branch_id,product,revision)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TRIGGER nidhi_company_policy_no_delete BEFORE DELETE ON nidhi_company_product_policies
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_COMPANY_POLICY';

CREATE TRIGGER nidhi_company_policy_transition BEFORE UPDATE ON nidhi_company_product_policies
FOR EACH ROW
BEGIN
  IF (
    OLD.id = NEW.id AND OLD.tenant_id = NEW.tenant_id AND OLD.app_type = NEW.app_type
    AND OLD.branch_id = NEW.branch_id AND OLD.product = NEW.product AND OLD.revision = NEW.revision
    AND OLD.maximum_rate = NEW.maximum_rate AND OLD.minimum_months = NEW.minimum_months
    AND OLD.maximum_months = NEW.maximum_months AND OLD.maker_id = NEW.maker_id
    AND OLD.reason = NEW.reason AND OLD.submitted_at = NEW.submitted_at AND OLD.evidence = NEW.evidence
    AND (
      (OLD.stage = 'MANAGEMENT' AND NEW.stage IN ('CHECKER','REJECTED')
        AND NEW.management_id IS NOT NULL AND NEW.management_id <> OLD.maker_id AND NEW.checker_id IS NULL)
      OR (OLD.stage = 'CHECKER' AND NEW.stage IN ('ACTIVE','REJECTED')
        AND OLD.management_id = NEW.management_id AND OLD.endorsed_at = NEW.endorsed_at
        AND NEW.checker_id IS NOT NULL AND NEW.checker_id NOT IN (OLD.maker_id,OLD.management_id))
      OR (OLD.stage = 'ACTIVE' AND NEW.stage = 'SUPERSEDED' AND OLD.management_id = NEW.management_id
        AND OLD.checker_id = NEW.checker_id AND OLD.endorsed_at = NEW.endorsed_at
        AND OLD.decided_at = NEW.decided_at AND OLD.review_note = NEW.review_note)
    )
  ) IS NOT TRUE THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IMMUTABLE_COMPANY_POLICY';
  END IF;
END;
