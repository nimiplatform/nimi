ALTER TABLE products ADD COLUMN active_cross_origin_isolation INTEGER NOT NULL DEFAULT 0;
ALTER TABLE releases ADD COLUMN cross_origin_isolation INTEGER NOT NULL DEFAULT 0;
DROP TRIGGER IF EXISTS activate_release;
CREATE TRIGGER activate_release AFTER UPDATE OF active_version, active_digest, active_routing_mode, active_cross_origin_isolation, active_shell_bootstrap_json ON products
WHEN NEW.active_version IS NOT NULL AND (OLD.active_version IS NOT NEW.active_version OR OLD.active_digest IS NOT NEW.active_digest OR OLD.active_routing_mode IS NOT NEW.active_routing_mode OR OLD.active_cross_origin_isolation IS NOT NEW.active_cross_origin_isolation OR OLD.active_shell_bootstrap_json IS NOT NEW.active_shell_bootstrap_json) BEGIN
  SELECT RAISE(ABORT,'Conflicting immutable Web release') WHERE EXISTS (
    SELECT 1 FROM releases WHERE app_id=NEW.app_id AND version=NEW.active_version AND (digest<>NEW.active_digest OR source_revision<>NEW.source_revision OR routing_mode<>NEW.active_routing_mode OR cross_origin_isolation<>NEW.active_cross_origin_isolation OR shell_bootstrap_json IS NOT NEW.active_shell_bootstrap_json));
  INSERT INTO releases(app_id,version,source_revision,digest,routing_mode,cross_origin_isolation,shell_bootstrap_json)
    SELECT NEW.app_id,NEW.active_version,NEW.source_revision,NEW.active_digest,NEW.active_routing_mode,NEW.active_cross_origin_isolation,NEW.active_shell_bootstrap_json
    WHERE NOT EXISTS (SELECT 1 FROM releases WHERE app_id=NEW.app_id AND version=NEW.active_version);
END;
