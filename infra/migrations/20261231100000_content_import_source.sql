-- +migrate Up

-- The name of the file a teacher's question came from, kept beside the upload it was part of, so that two uploads of one day can be told apart.
ALTER TABLE content.item_provenance
  ADD COLUMN import_source text;

-- +migrate Down
ALTER TABLE IF EXISTS content.item_provenance
  DROP COLUMN IF EXISTS import_source;
