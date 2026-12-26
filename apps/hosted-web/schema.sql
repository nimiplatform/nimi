CREATE TABLE IF NOT EXISTS registry_state (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  revision TEXT NOT NULL,
  checked_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS products (
  slug TEXT PRIMARY KEY,
  app_id TEXT NOT NULL UNIQUE,
  pc_target_versions_json TEXT NOT NULL DEFAULT '{}',
  visible INTEGER NOT NULL,
  blocked INTEGER NOT NULL,
  origin TEXT,
  client_id TEXT,
  source_revision INTEGER,
  source_active INTEGER NOT NULL,
  policy_commit TEXT NOT NULL,
  active_version TEXT,
  active_digest TEXT,
  active_routing_mode TEXT NOT NULL DEFAULT 'static-pages',
  active_cross_origin_isolation INTEGER NOT NULL DEFAULT 0,
  active_shell_bootstrap_json TEXT,
  pending INTEGER NOT NULL DEFAULT 0,
  ready INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS pending_web_publications ON products(app_id)
  WHERE pending=1 AND blocked=0 AND source_active=1;
CREATE TABLE IF NOT EXISTS releases (
  app_id TEXT NOT NULL,
  version TEXT NOT NULL,
  source_revision INTEGER NOT NULL,
  digest TEXT NOT NULL,
  routing_mode TEXT NOT NULL DEFAULT 'static-pages',
  cross_origin_isolation INTEGER NOT NULL DEFAULT 0,
  shell_bootstrap_json TEXT,
  PRIMARY KEY (app_id, version)
);
CREATE TRIGGER IF NOT EXISTS activate_release AFTER UPDATE OF active_version, active_digest, active_routing_mode, active_cross_origin_isolation, active_shell_bootstrap_json ON products
WHEN NEW.active_version IS NOT NULL AND (OLD.active_version IS NOT NEW.active_version OR OLD.active_digest IS NOT NEW.active_digest OR OLD.active_routing_mode IS NOT NEW.active_routing_mode OR OLD.active_cross_origin_isolation IS NOT NEW.active_cross_origin_isolation OR OLD.active_shell_bootstrap_json IS NOT NEW.active_shell_bootstrap_json) BEGIN
  SELECT RAISE(ABORT,'Conflicting immutable Web release') WHERE EXISTS (
    SELECT 1 FROM releases WHERE app_id=NEW.app_id AND version=NEW.active_version AND (digest<>NEW.active_digest OR source_revision<>NEW.source_revision OR routing_mode<>NEW.active_routing_mode OR cross_origin_isolation<>NEW.active_cross_origin_isolation OR shell_bootstrap_json IS NOT NEW.active_shell_bootstrap_json));
  INSERT INTO releases(app_id,version,source_revision,digest,routing_mode,cross_origin_isolation,shell_bootstrap_json)
    SELECT NEW.app_id,NEW.active_version,NEW.source_revision,NEW.active_digest,NEW.active_routing_mode,NEW.active_cross_origin_isolation,NEW.active_shell_bootstrap_json
    WHERE NOT EXISTS (SELECT 1 FROM releases WHERE app_id=NEW.app_id AND version=NEW.active_version);
END;
CREATE TABLE IF NOT EXISTS platform_shell_state (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  active_version TEXT NOT NULL,
  active_shell_digest TEXT NOT NULL,
  active_preload_digest TEXT NOT NULL,
  active_agent_digest TEXT NOT NULL,
  canary_version TEXT,
  canary_shell_digest TEXT,
  canary_preload_digest TEXT,
  canary_agent_digest TEXT,
  canary_slugs_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);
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
CREATE TABLE IF NOT EXISTS storefront_technical_docs (
  app_id TEXT NOT NULL,
  version TEXT NOT NULL,
  target_id TEXT NOT NULL,
  app_info_sha TEXT NOT NULL,
  doc_key TEXT NOT NULL,
  PRIMARY KEY (app_id, version)
);
CREATE TABLE IF NOT EXISTS storefront_view_clock (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  sequence INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS storefront_products_insert AFTER INSERT ON products BEGIN
  INSERT INTO storefront_view_clock VALUES(1,1) ON CONFLICT(singleton) DO UPDATE SET sequence=sequence+1;
END;
CREATE TRIGGER IF NOT EXISTS storefront_products_delete AFTER DELETE ON products BEGIN
  INSERT INTO storefront_view_clock VALUES(1,1) ON CONFLICT(singleton) DO UPDATE SET sequence=sequence+1;
END;
CREATE TRIGGER IF NOT EXISTS storefront_products_update AFTER UPDATE OF visible, blocked, origin, source_active, ready, active_version, active_shell_bootstrap_json, client_id, pc_target_versions_json ON products
WHEN OLD.visible IS NOT NEW.visible OR OLD.blocked IS NOT NEW.blocked OR OLD.origin IS NOT NEW.origin
  OR OLD.source_active IS NOT NEW.source_active OR OLD.ready IS NOT NEW.ready
  OR OLD.active_version IS NOT NEW.active_version OR OLD.client_id IS NOT NEW.client_id
  OR OLD.active_shell_bootstrap_json IS NOT NEW.active_shell_bootstrap_json
  OR OLD.pc_target_versions_json IS NOT NEW.pc_target_versions_json BEGIN
  INSERT INTO storefront_view_clock VALUES(1,1) ON CONFLICT(singleton) DO UPDATE SET sequence=sequence+1;
END;
CREATE TRIGGER IF NOT EXISTS storefront_products_v2_update AFTER UPDATE OF card_json ON storefront_products_v2 BEGIN
  INSERT INTO storefront_view_clock VALUES(1,1) ON CONFLICT(singleton) DO UPDATE SET sequence=sequence+1;
END;
CREATE TRIGGER IF NOT EXISTS storefront_technical_docs_update AFTER UPDATE ON storefront_technical_docs BEGIN
  INSERT INTO storefront_view_clock VALUES(1,1) ON CONFLICT(singleton) DO UPDATE SET sequence=sequence+1;
END;
CREATE TRIGGER IF NOT EXISTS storefront_technical_docs_delete AFTER DELETE ON storefront_technical_docs BEGIN
  INSERT INTO storefront_view_clock VALUES(1,1) ON CONFLICT(singleton) DO UPDATE SET sequence=sequence+1;
END;
CREATE TRIGGER IF NOT EXISTS storefront_technical_docs_insert AFTER INSERT ON storefront_technical_docs BEGIN
  INSERT INTO storefront_view_clock VALUES(1,1) ON CONFLICT(singleton) DO UPDATE SET sequence=sequence+1;
END;
