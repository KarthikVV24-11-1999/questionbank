-- Checking an answer makes it final (M8 Track P, P-1, ADR-0066).
--
-- A practice learner is told whether an answer was right, and then shown why. Scoring reads the LAST answer of a slot, so an answer that could
-- still be changed after the verdict would let a learner read the solution, switch to the right option and be recorded as knowing the topic.
-- The fact that closes that door is one row, here: "this slot was checked". It is written once, never changed, and from then on the database
-- itself refuses every event that would alter the answer, so the rule does not rest on a handler remembering it.
--
-- **Append-only, one row per attempt and slot.** `slot_check_pin_matches_slot` ties the row to the item version the slot pinned, as a response event is.
-- A second check of the same slot is the primary key's refusal, which the repository turns into "return the same answer, write nothing".
--
-- **Only an open practice run is checked.** `slot_check_requires_open_immediate_attempt` reads the attempt row FOR SHARE (so a submission waits for the insert) and refuses a mock, an attempt
-- that is not in progress, and a run whose pinned delivery is not `feedbackMode = immediate`: a mock is refused whatever is asked, by the table and
-- not only by the handler that asked.
--
-- **No answer can slip in between.** `classify_response_event` reads the attempt row FOR SHARE (see 20260907110000). A check takes the same row FOR
-- UPDATE, commits, and only then reads the log and judges; an event insert in flight holds the row and the check waits for it, and a check in flight
-- holds the row and the event waits and then finds the `slot_check` row. Either the event is in the log the check judges, or the event is refused.
--
-- **What is refused, and what is not.** `select`, `change`, `clear` and `skip` alter or withdraw the answer, or give up on the question after it was
-- looked at: all four are refused for a checked slot with `assessment_slot_already_checked`. `visit`, `leave`, `flag` and `unflag` say nothing about
-- the answer and are still taken, so a learner can go back to read, and flag, a question they have checked.
--
-- **The effort gate.** `assessment.solution_release` (20261030110000) opened a practice slot as soon as it carried an answer. It now opens an open attempt's
-- slot when it is checked, and not when it is merely answered: the solution cannot be read while the answer can still change. A submitted attempt
-- behaves as before (a slot with effort is open), and a checked slot stays open after submission.

-- +migrate Up

CREATE TABLE assessment.slot_check (
  attempt_id      uuid NOT NULL,
  slot_id         uuid NOT NULL,
  item_version_id uuid NOT NULL,
  checked_at      timestamptz NOT NULL DEFAULT now(),

  PRIMARY KEY (attempt_id, slot_id),
  CONSTRAINT slot_check_pin_matches_slot FOREIGN KEY (attempt_id, slot_id, item_version_id)
    REFERENCES assessment.attempt_slot (attempt_id, slot_id, item_version_id)
);

CREATE OR REPLACE FUNCTION assessment.require_open_immediate_attempt_for_check() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  attempt_state text;
  attempt_mode text;
  attempt_feedback text;
BEGIN
  SELECT state, mode, COALESCE(delivery_policy ->> 'feedbackMode', '')
    INTO attempt_state, attempt_mode, attempt_feedback
    FROM assessment.attempt WHERE attempt_id = NEW.attempt_id FOR SHARE;
  IF attempt_mode IS DISTINCT FROM 'practice' OR attempt_feedback <> 'immediate' THEN
    RAISE EXCEPTION 'assessment_slot_check_refused: attempt % does not give feedback while it is being sat', NEW.attempt_id
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF attempt_state IS DISTINCT FROM 'in_progress' THEN
    RAISE EXCEPTION 'assessment_slot_check_refused: attempt % is %, not in progress', NEW.attempt_id, COALESCE(attempt_state, 'unknown')
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER slot_check_requires_open_immediate_attempt
  BEFORE INSERT ON assessment.slot_check
  FOR EACH ROW EXECUTE FUNCTION assessment.require_open_immediate_attempt_for_check();

CREATE TRIGGER slot_check_append_only
  BEFORE UPDATE OR DELETE ON assessment.slot_check
  FOR EACH ROW EXECUTE FUNCTION platform.reject_any_mutation();

CREATE OR REPLACE FUNCTION assessment.classify_response_event() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  attempt_state text;
BEGIN
  -- FOR SHARE: a submission is an UPDATE of this row, so it waits for this
  -- insert to commit, and an event is classified against the state it will
  -- actually be stored under. A check takes the same row FOR UPDATE, so a
  -- check and an answer are ordered by it (see slot_check).
  SELECT state INTO attempt_state FROM assessment.attempt WHERE attempt_id = NEW.attempt_id FOR SHARE;
  IF attempt_state = 'in_progress' THEN
    NEW.after_submission := false;
  ELSIF attempt_state = 'submitted' THEN
    NEW.after_submission := true;
  ELSE
    RAISE EXCEPTION 'assessment_attempt_not_accepting_responses: attempt % is %', NEW.attempt_id, COALESCE(attempt_state, 'unknown')
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.kind IN ('select', 'change', 'clear', 'skip')
     AND EXISTS (SELECT 1 FROM assessment.slot_check c WHERE c.attempt_id = NEW.attempt_id AND c.slot_id = NEW.slot_id) THEN
    RAISE EXCEPTION 'assessment_slot_already_checked: slot % of attempt % was checked, and a checked answer is final', NEW.slot_id, NEW.attempt_id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

-- The effort gate, per slot. `has_effort` and `attempt_allows` keep their names and their meaning for a submitted attempt; `released` is what a reader asks.
CREATE OR REPLACE VIEW assessment.solution_release AS
SELECT s.attempt_id,
       s.slot_id,
       s.item_version_id,
       a.student_id,
       EXISTS (
         SELECT 1
           FROM assessment.response_event e
          WHERE e.attempt_id = s.attempt_id
            AND e.slot_id = s.slot_id
            AND e.kind IN ('select', 'change', 'skip')
       ) AS has_effort,
       (a.state = 'submitted' OR c.slot_id IS NOT NULL) AS attempt_allows,
       (
         c.slot_id IS NOT NULL
         OR (
           a.state = 'submitted'
           AND EXISTS (
             SELECT 1
               FROM assessment.response_event e
              WHERE e.attempt_id = s.attempt_id
                AND e.slot_id = s.slot_id
                AND e.kind IN ('select', 'change', 'skip')
           )
         )
       ) AS released
  FROM assessment.attempt_slot s
  JOIN assessment.attempt a ON a.attempt_id = s.attempt_id
  LEFT JOIN assessment.slot_check c ON c.attempt_id = s.attempt_id AND c.slot_id = s.slot_id;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'questionbank_app') THEN
    REVOKE UPDATE, DELETE, TRUNCATE ON assessment.slot_check FROM questionbank_app;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON assessment.solution_release FROM questionbank_app;
  END IF;
END $$;

-- +migrate Down

-- Tolerant of a database where the schema or the objects are already gone, as the reversal of the whole sequence runs every down script against whatever state it finds.
DROP VIEW IF EXISTS assessment.solution_release;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'assessment' AND table_name = 'attempt_slot')
     AND EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'assessment' AND table_name = 'attempt')
     AND EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'assessment' AND table_name = 'response_event') THEN
    CREATE VIEW assessment.solution_release AS
    SELECT s.attempt_id,
           s.slot_id,
           s.item_version_id,
           a.student_id,
           EXISTS (
             SELECT 1 FROM assessment.response_event e
              WHERE e.attempt_id = s.attempt_id AND e.slot_id = s.slot_id AND e.kind IN ('select', 'change', 'skip')
           ) AS has_effort,
           (a.state = 'submitted' OR COALESCE(a.delivery_policy ->> 'feedbackMode', '') = 'immediate') AS attempt_allows,
           (
             EXISTS (
               SELECT 1 FROM assessment.response_event e
                WHERE e.attempt_id = s.attempt_id AND e.slot_id = s.slot_id AND e.kind IN ('select', 'change', 'skip')
             )
             AND (a.state = 'submitted' OR COALESCE(a.delivery_policy ->> 'feedbackMode', '') = 'immediate')
           ) AS released
      FROM assessment.attempt_slot s
      JOIN assessment.attempt a ON a.attempt_id = s.attempt_id;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'questionbank_app') THEN
      REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON assessment.solution_release FROM questionbank_app;
    END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'assessment' AND p.proname = 'classify_response_event') THEN
    CREATE OR REPLACE FUNCTION assessment.classify_response_event() RETURNS trigger
    LANGUAGE plpgsql AS $f$
    DECLARE
      attempt_state text;
    BEGIN
      SELECT state INTO attempt_state FROM assessment.attempt WHERE attempt_id = NEW.attempt_id FOR SHARE;
      IF attempt_state = 'in_progress' THEN
        NEW.after_submission := false;
      ELSIF attempt_state = 'submitted' THEN
        NEW.after_submission := true;
      ELSE
        RAISE EXCEPTION 'assessment_attempt_not_accepting_responses: attempt % is %', NEW.attempt_id, COALESCE(attempt_state, 'unknown')
          USING ERRCODE = 'restrict_violation';
      END IF;
      RETURN NEW;
    END $f$;
  END IF;
END $$;

DROP TABLE IF EXISTS assessment.slot_check;
DROP FUNCTION IF EXISTS assessment.require_open_immediate_attempt_for_check();
