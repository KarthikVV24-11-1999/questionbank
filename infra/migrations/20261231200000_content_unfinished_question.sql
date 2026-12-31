-- +migrate Up

-- A half-written question, kept for its author and nobody else. It is not a question: a question has words in every part, which the domain holds it to, so what is not there yet is kept as the writer's own
-- page and becomes a question once it is complete. Nothing is reviewed, published or counted from here.
CREATE TABLE content.unfinished_question (
  unfinished_id uuid PRIMARY KEY,
  author_id     uuid NOT NULL,
  -- the question being mended, where the half-written page is a change to one the account already holds
  item_id       uuid,
  draft         jsonb NOT NULL CHECK (jsonb_typeof(draft) = 'object'),
  draft_schema_version integer NOT NULL DEFAULT 1,
  updated_at    timestamptz NOT NULL
);
CREATE INDEX unfinished_question_by_author ON content.unfinished_question (author_id, updated_at DESC);

-- +migrate Down
DROP TABLE IF EXISTS content.unfinished_question;
