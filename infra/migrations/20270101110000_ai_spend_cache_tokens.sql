-- What a provider's prompt cache was billed for (AI-ARCHITECTURE §14). Cache reads and writes are billed apart from input, so a ledger without them
-- records less than was spent, and a budget read from it would let more be spent than was reserved. The total is derived again to include them.

-- +migrate Up

ALTER TABLE ai.ai_spend_ledger
  ADD COLUMN cache_read_tokens bigint NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
  ADD COLUMN cache_write_tokens bigint NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0),
  DROP COLUMN total_tokens;

ALTER TABLE ai.ai_spend_ledger
  ADD COLUMN total_tokens bigint GENERATED ALWAYS AS (input_tokens + output_tokens + cache_read_tokens + cache_write_tokens) STORED;

-- +migrate Down

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'ai' AND table_name = 'ai_spend_ledger') THEN
    ALTER TABLE ai.ai_spend_ledger
      DROP COLUMN IF EXISTS total_tokens,
      DROP COLUMN IF EXISTS cache_read_tokens,
      DROP COLUMN IF EXISTS cache_write_tokens;
    ALTER TABLE ai.ai_spend_ledger
      ADD COLUMN total_tokens bigint GENERATED ALWAYS AS (input_tokens + output_tokens) STORED;
  END IF;
END $$;
