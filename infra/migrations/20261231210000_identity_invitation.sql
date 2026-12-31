-- +migrate Up

-- A person an administrator adds sets their first password with a code from a message, as a person who forgot one does; the code is its own kind, so that it is good for longer and for nothing else.
ALTER TABLE identity.one_time_token DROP CONSTRAINT one_time_token_purpose_check;
ALTER TABLE identity.one_time_token ADD CONSTRAINT one_time_token_purpose_check CHECK (purpose IN ('email_verification', 'password_recovery', 'invitation'));

-- +migrate Down
-- Guarded, because a revert is also run against a database that was only partly built.
DO $$
BEGIN
  IF to_regclass('identity.one_time_token') IS NOT NULL THEN
    DELETE FROM identity.one_time_token WHERE purpose = 'invitation';
    ALTER TABLE identity.one_time_token DROP CONSTRAINT IF EXISTS one_time_token_purpose_check;
    ALTER TABLE identity.one_time_token ADD CONSTRAINT one_time_token_purpose_check CHECK (purpose IN ('email_verification', 'password_recovery'));
  END IF;
END $$;
