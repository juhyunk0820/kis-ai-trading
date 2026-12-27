-- One isolated account database. Never reassign existing evidence to a different account.
CREATE TABLE IF NOT EXISTS ontology_scope (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  mode text NOT NULL, production boolean NOT NULL, binding text
);
