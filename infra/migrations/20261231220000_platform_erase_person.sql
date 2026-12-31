-- +migrate Up

-- Removing a person. Their account, and for a student everything they practised, goes in one transaction and by one function, because what it removes is otherwise
-- append-only and the application's role has no privilege to remove it. What a member of staff wrote or reviewed stays: it names them by an id that no longer resolves.

-- True only inside that function: the setting says so, and the code running is the function's owner, so a session that merely sets the setting removes nothing.
CREATE FUNCTION platform.erasing() RETURNS boolean
LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN coalesce(current_setting('qb.erasing', true), '') = 'on'
     AND current_user = (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid = to_regprocedure('platform.erase_person(uuid)'));
END $$;

CREATE FUNCTION platform.erase_person(person uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  PERFORM set_config('qb.erasing', 'on', true);

  DELETE FROM learning.report_finding WHERE report_id IN (SELECT report_id FROM learning.diagnostic_report WHERE learner_ref = person);
  DELETE FROM learning.diagnostic_report WHERE learner_ref = person;
  DELETE FROM learning.error_entry WHERE learner_ref = person;
  DELETE FROM learning.mastery_transition_evidence WHERE transition_id IN (SELECT transition_id FROM learning.mastery_transition WHERE learner_ref = person);
  DELETE FROM learning.transition_revocation WHERE transition_id IN (SELECT transition_id FROM learning.mastery_transition WHERE learner_ref = person);
  DELETE FROM learning.evidence_correction WHERE evidence_id IN (SELECT evidence_id FROM learning.mastery_evidence WHERE learner_ref = person);
  DELETE FROM learning.mastery_transition WHERE learner_ref = person;
  DELETE FROM learning.mastery_evidence WHERE learner_ref = person;
  DELETE FROM learning.review_escalation_resolution WHERE learner_ref = person;
  DELETE FROM learning.review_escalation WHERE learner_ref = person;
  DELETE FROM learning.review_schedule WHERE learner_ref = person;
  DELETE FROM learning.concept_state WHERE learner_ref = person;
  DELETE FROM learning.study_session WHERE learner_ref = person;
  DELETE FROM learning.bookmark WHERE learner_ref = person;
  DELETE FROM learning.learner_profile WHERE learner_ref = person;

  DELETE FROM scoring.score_record WHERE attempt_id IN (SELECT attempt_id FROM assessment.attempt WHERE student_id = person);
  DELETE FROM assessment.response_event WHERE attempt_id IN (SELECT attempt_id FROM assessment.attempt WHERE student_id = person);
  DELETE FROM assessment.slot_check WHERE attempt_id IN (SELECT attempt_id FROM assessment.attempt WHERE student_id = person);
  -- what was answered and scored is gone; which questions were handed out stays, under an id that is nobody's, so that how often each was shown is still counted
  UPDATE assessment.attempt SET student_id = gen_random_uuid() WHERE student_id = person;

  DELETE FROM content.unfinished_question WHERE author_id = person;
  DELETE FROM platform.outbox_message WHERE principal_id = person OR position(person::text in payload::text) > 0;

  DELETE FROM identity.one_time_token WHERE user_id = person;
  DELETE FROM identity.session WHERE user_id = person;
  DELETE FROM identity.credential WHERE user_id = person;
  DELETE FROM identity.app_user WHERE user_id = person;

  PERFORM set_config('qb.erasing', '', true);
END $$;

REVOKE ALL ON FUNCTION platform.erase_person(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.erase_person(uuid) TO questionbank_app;

-- Each guard the function has to pass is remade with one condition, and is otherwise as it was.
DO $$
DECLARE
  guard record;
BEGIN
  FOR guard IN
    SELECT t.oid, t.tgname, t.tgrelid::regclass AS relation, pg_get_triggerdef(t.oid) AS definition
      FROM pg_trigger t
     WHERE NOT t.tgisinternal AND (t.tgrelid = ANY (ARRAY[
       'learning.report_finding', 'learning.diagnostic_report', 'learning.error_entry', 'learning.mastery_transition_evidence', 'learning.transition_revocation',
       'learning.evidence_correction', 'learning.mastery_transition', 'learning.mastery_evidence', 'learning.review_escalation_resolution', 'learning.review_escalation',
       'scoring.score_record', 'scoring.section_score', 'scoring.item_outcome', 'assessment.response_event', 'assessment.slot_check']::regclass[])
       AND (t.tgtype & 8) > 0
       -- and the one rule that an attempt's owner never changes, since erasing gives it to nobody
       OR t.tgrelid = 'assessment.attempt'::regclass AND t.tgname = 'attempt_guarded_update')
  LOOP
    EXECUTE format('DROP TRIGGER %I ON %s', guard.tgname, guard.relation);
    EXECUTE replace(guard.definition, ' FOR EACH ROW EXECUTE ', ' FOR EACH ROW WHEN (NOT platform.erasing()) EXECUTE ');
  END LOOP;
END $$;

-- +migrate Down
-- Guarded, because a revert is also run against a database that was only partly built.
DO $$
DECLARE
  guard record;
BEGIN
  IF to_regprocedure('platform.erasing()') IS NOT NULL THEN
    FOR guard IN
      SELECT t.tgname, t.tgrelid::regclass AS relation, pg_get_triggerdef(t.oid) AS definition
        FROM pg_trigger t WHERE NOT t.tgisinternal AND pg_get_triggerdef(t.oid) LIKE '%platform.erasing()%'
    LOOP
      EXECUTE format('DROP TRIGGER %I ON %s', guard.tgname, guard.relation);
      EXECUTE regexp_replace(guard.definition, ' WHEN \(.*\) EXECUTE ', ' EXECUTE ');
    END LOOP;
  END IF;
END $$;
DROP FUNCTION IF EXISTS platform.erase_person(uuid);
DROP FUNCTION IF EXISTS platform.erasing();
