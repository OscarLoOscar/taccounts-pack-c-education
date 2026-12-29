-- Track which bank/cash account was used for each payment.
ALTER TABLE payments
  ADD COLUMN bank_account_code TEXT NOT NULL DEFAULT '1010';
