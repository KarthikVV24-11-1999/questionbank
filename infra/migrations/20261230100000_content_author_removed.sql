-- +migrate Up

-- A question a reviewer sent back or did not accept can be taken off its author's own list. It is hidden and not erased: a review is attached to it, and nothing past a draft is ever deleted.
ALTER TABLE content.item
  ADD COLUMN author_removed_at timestamptz;

-- +migrate Down
ALTER TABLE IF EXISTS content.item
  DROP COLUMN IF EXISTS author_removed_at;
