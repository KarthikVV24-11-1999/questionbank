-- +migrate Up

-- A session remembers when its person last typed their password again (Track R, ADR-0067).
--
-- The five contexts that ask for "step-up" before a publication, an approval or a change of roles used to take a header the caller sent. Anyone holding a staff
-- session could send it. The fact now lives here, on the session, written by the one route that checks a password for it, and read by nothing else: a session that never
-- re-entered its password has a null here, and one that did has the instant it did, which the application counts ten minutes from. A rotated session is a new row, so the
-- new one starts without it.
ALTER TABLE identity.session ADD COLUMN stepped_up_at timestamptz;

-- +migrate Down
ALTER TABLE IF EXISTS identity.session DROP COLUMN IF EXISTS stepped_up_at;
