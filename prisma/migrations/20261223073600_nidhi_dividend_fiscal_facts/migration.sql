-- Optional, independently certified financial revision inputs. Legacy rows remain unverified.
ALTER TABLE `nidhi_statutory_inputs`
    ADD COLUMN `dividend_fiscal_year` VARCHAR(16) NULL,
    ADD COLUMN `dividend_distributable_profit` DECIMAL(18, 2) NULL;
