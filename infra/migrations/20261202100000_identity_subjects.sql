-- +migrate Up

-- The subjects an author or a reviewer writes and reviews in, kept apart from the roles (Track S).
--
-- A subject used to be a second kind of role, `subject:physics`, which the role command refused as a word that is not a role and the sign-in dropped as one the application
-- does not know. So nobody could be given one, and an author with no subject could write nothing. A subject is a different fact from a role: it narrows what an authoring
-- role may touch and grants nothing of its own. It is stored here, from a closed list the database holds too, and reaches the content policies as the `subject:` entries they
-- already read.
ALTER TABLE identity.app_user
  ADD COLUMN subjects text[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT app_user_subjects_are_known CHECK (subjects <@ ARRAY['physics', 'chemistry', 'mathematics', 'biology']::text[]);

-- +migrate Down
ALTER TABLE IF EXISTS identity.app_user
  DROP CONSTRAINT IF EXISTS app_user_subjects_are_known,
  DROP COLUMN IF EXISTS subjects;
