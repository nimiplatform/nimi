CREATE TABLE IF NOT EXISTS storefront_active_catalog (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  revision TEXT NOT NULL,
  registry_commit TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS storefront_home (
  revision TEXT PRIMARY KEY,
  document_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS storefront_taxonomy (
  revision TEXT PRIMARY KEY,
  document_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS storefront_publishers (
  revision TEXT NOT NULL,
  publisher_id TEXT NOT NULL,
  document_json TEXT NOT NULL,
  PRIMARY KEY (revision, publisher_id)
);
CREATE TABLE IF NOT EXISTS storefront_products_v2 (
  revision TEXT NOT NULL,
  app_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  publisher_id TEXT,
  primary_genre TEXT,
  featured_rank INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  sort_name TEXT NOT NULL,
  search_text TEXT NOT NULL,
  genres_json TEXT NOT NULL,
  tags_json TEXT NOT NULL,
  modes_json TEXT NOT NULL,
  card_json TEXT NOT NULL,
  detail_key TEXT,
  PRIMARY KEY (revision, app_id),
  UNIQUE (revision, slug)
);
CREATE INDEX IF NOT EXISTS storefront_v2_featured ON storefront_products_v2(revision,featured_rank,slug);
CREATE INDEX IF NOT EXISTS storefront_v2_name ON storefront_products_v2(revision,sort_name,slug);
CREATE INDEX IF NOT EXISTS storefront_v2_updated ON storefront_products_v2(revision,updated_at DESC,slug);
CREATE TABLE IF NOT EXISTS storefront_media_revisions (
  app_id TEXT NOT NULL,
  storefront_revision INTEGER NOT NULL,
  manifest_sha TEXT NOT NULL,
  archive_sha TEXT NOT NULL,
  detail_key TEXT NOT NULL,
  slots_json TEXT NOT NULL,
  PRIMARY KEY (app_id, storefront_revision)
);
