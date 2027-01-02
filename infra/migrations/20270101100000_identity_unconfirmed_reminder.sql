-- +migrate Up
-- When the person was told that an account whose address was never confirmed is about to be removed. No account is removed by age until two days after it.
ALTER TABLE identity.app_user ADD COLUMN unconfirmed_reminded_at timestamptz;

-- +migrate Down
DO $$
BEGIN
  IF to_regclass('identity.app_user') IS NOT NULL THEN
    ALTER TABLE identity.app_user DROP COLUMN IF EXISTS unconfirmed_reminded_at;
  END IF;
END $$;
