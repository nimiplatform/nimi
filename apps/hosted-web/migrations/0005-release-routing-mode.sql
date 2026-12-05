-- Run node apps/hosted-web/publish.mjs migrate <registry-checkout> for an
-- idempotent migration on existing D1 databases.
ALTER TABLE releases ADD COLUMN routing_mode TEXT NOT NULL DEFAULT 'static-pages';
ALTER TABLE products ADD COLUMN active_routing_mode TEXT NOT NULL DEFAULT 'static-pages';
DROP TRIGGER IF EXISTS activate_release;
CREATE TRIGGER activate_release AFTER UPDATE OF active_version, active_digest, active_routing_mode ON products
WHEN NEW.active_version IS NOT NULL AND (OLD.active_version IS NOT NEW.active_version OR OLD.active_digest IS NOT NEW.active_digest OR OLD.active_routing_mode IS NOT NEW.active_routing_mode) BEGIN
  SELECT RAISE(ABORT,'Conflicting immutable Web release') WHERE EXISTS (
    SELECT 1 FROM releases WHERE app_id=NEW.app_id AND version=NEW.active_version AND (digest<>NEW.active_digest OR source_revision<>NEW.source_revision OR routing_mode<>NEW.active_routing_mode));
  INSERT INTO releases(app_id,version,source_revision,digest,routing_mode)
    SELECT NEW.app_id,NEW.active_version,NEW.source_revision,NEW.active_digest,NEW.active_routing_mode
    WHERE NOT EXISTS (SELECT 1 FROM releases WHERE app_id=NEW.app_id AND version=NEW.active_version);
END;
