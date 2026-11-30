CREATE TABLE IF NOT EXISTS storefront_technical_docs (
  app_id TEXT NOT NULL,
  version TEXT NOT NULL,
  target_id TEXT NOT NULL,
  app_info_sha TEXT NOT NULL,
  doc_key TEXT NOT NULL,
  PRIMARY KEY (app_id, version)
);
