-- +migrate Up
-- Where a run's background work has got to. A run itself never changes; a run with no row here has not been picked up yet.
CREATE TABLE ai.generation_job (
  run_id      uuid PRIMARY KEY REFERENCES ai.generation_run (run_id),
  state       text NOT NULL CHECK (state IN ('working', 'ready', 'failed')),
  reason      text,
  attempts    integer NOT NULL DEFAULT 1 CHECK (attempts > 0),
  claimed_at  timestamptz NOT NULL,
  finished_at timestamptz
);

-- Why a person turned a question down, and which draft an accepted one became.
ALTER TABLE ai.candidate_decision
  ADD COLUMN reason text CHECK (reason IS NULL OR length(btrim(reason)) > 0),
  ADD COLUMN content_item_id uuid;
CREATE INDEX candidate_decision_item_idx ON ai.candidate_decision (content_item_id) WHERE content_item_id IS NOT NULL;

-- A month's ceiling may be declared again. Every declaration is kept and the latest one holds.
ALTER TABLE ai.ai_budget DROP CONSTRAINT ai_budget_feature_period_key;
CREATE INDEX ai_budget_latest_idx ON ai.ai_budget (feature, period, declared_at);

-- An evaluation runs before any run may, so what it costs belongs to no run.
ALTER TABLE ai.ai_spend_ledger ALTER COLUMN run_id DROP NOT NULL;
ALTER TABLE ai.ai_spend_ledger
  ADD CONSTRAINT ai_spend_ledger_run_or_evaluation CHECK (run_id IS NOT NULL OR feature = 'generation_evaluation');

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'questionbank_app') THEN
    GRANT SELECT, INSERT, UPDATE ON ai.generation_job TO questionbank_app;
    REVOKE DELETE, TRUNCATE ON ai.generation_job FROM questionbank_app;
  END IF;
END $$;

-- +migrate Down
DROP TABLE IF EXISTS ai.generation_job;
DO $$
BEGIN
  IF to_regclass('ai.candidate_decision') IS NOT NULL THEN
    DROP INDEX IF EXISTS ai.candidate_decision_item_idx;
    ALTER TABLE ai.candidate_decision DROP COLUMN IF EXISTS reason, DROP COLUMN IF EXISTS content_item_id;
  END IF;
  IF to_regclass('ai.ai_budget') IS NOT NULL THEN
    DROP INDEX IF EXISTS ai.ai_budget_latest_idx;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_budget_feature_period_key')
       AND NOT EXISTS (SELECT 1 FROM ai.ai_budget GROUP BY feature, period HAVING count(*) > 1) THEN
      ALTER TABLE ai.ai_budget ADD CONSTRAINT ai_budget_feature_period_key UNIQUE (feature, period);
    END IF;
  END IF;
  IF to_regclass('ai.ai_spend_ledger') IS NOT NULL THEN
    ALTER TABLE ai.ai_spend_ledger DROP CONSTRAINT IF EXISTS ai_spend_ledger_run_or_evaluation;
    IF NOT EXISTS (SELECT 1 FROM ai.ai_spend_ledger WHERE run_id IS NULL) THEN
      ALTER TABLE ai.ai_spend_ledger ALTER COLUMN run_id SET NOT NULL;
    END IF;
  END IF;
END $$;
