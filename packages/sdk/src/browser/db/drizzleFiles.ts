// This file embeds the drizzle migration files as strings for browser runtime
// These files are copied from packages/sdk/src/db/drizzle at build time

// Individual migration SQL files
export const migrationSql_0000_married_malice = `CREATE TABLE \`appState\` (
	\`key\` text,
	\`value\` text,
	\`created_at\` integer,
	\`updated_at\` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX \`appState_key_unique\` ON \`appState\` (\`key\`);--> statement-breakpoint
CREATE TABLE \`config\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`key\` text NOT NULL,
	\`text\` text,
	\`json\` text,
	\`blob\` blob
);
--> statement-breakpoint
CREATE TABLE \`metadata\` (
	\`local_id\` text,
	\`uid\` text,
	\`property_name\` text,
	\`property_value\` text,
	\`schema_uid\` text,
	\`model_type\` text,
	\`seed_local_id\` text,
	\`seed_uid\` text,
	\`version_local_id\` text,
	\`version_uid\` text,
	\`eas_data_type\` text,
	\`ref_value_type\` text,
	\`ref_schema_uid\` text,
	\`ref_seed_type\` text,
	\`ref_resolved_value\` text,
	\`ref_resolved_display_value\` text,
	\`local_storage_dir\` text,
	\`attestation_raw\` text,
	\`attestation_created_at\` integer,
	\`content_hash\` text,
	\`created_at\` integer,
	\`updated_at\` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX \`metadata_local_id_unique\` ON \`metadata\` (\`local_id\`);--> statement-breakpoint
CREATE TABLE \`models\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`name\` text NOT NULL,
	\`schema_file_id\` text
);
--> statement-breakpoint
CREATE TABLE \`properties\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`name\` text NOT NULL,
	\`data_type\` text NOT NULL,
	\`model_id\` integer NOT NULL,
	\`ref_model_id\` integer,
	\`ref_value_type\` text,
	\`schema_file_id\` text,
	FOREIGN KEY (\`model_id\`) REFERENCES \`models\`(\`id\`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (\`ref_model_id\`) REFERENCES \`models\`(\`id\`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX \`unique_name_model_id\` ON \`properties\` (\`name\`,\`model_id\`);--> statement-breakpoint
CREATE TABLE \`model_schemas\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`model_id\` integer,
	\`schema_id\` integer,
	FOREIGN KEY (\`model_id\`) REFERENCES \`models\`(\`id\`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (\`schema_id\`) REFERENCES \`schemas\`(\`id\`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE \`model_uids\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`uid\` text NOT NULL,
	\`model_id\` integer NOT NULL,
	FOREIGN KEY (\`model_id\`) REFERENCES \`models\`(\`id\`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX \`model_uids_model_id_unique\` ON \`model_uids\` (\`model_id\`);--> statement-breakpoint
CREATE TABLE \`property_uids\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`uid\` text NOT NULL,
	\`property_id\` integer NOT NULL,
	FOREIGN KEY (\`property_id\`) REFERENCES \`models\`(\`id\`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX \`property_uids_property_id_unique\` ON \`property_uids\` (\`property_id\`);--> statement-breakpoint
CREATE TABLE \`schemas\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`name\` text NOT NULL,
	\`version\` integer NOT NULL,
	\`schema_file_id\` text,
	\`created_at\` integer,
	\`updated_at\` integer
);
--> statement-breakpoint
CREATE TABLE \`seeds\` (
	\`local_id\` text,
	\`uid\` text,
	\`schema_uid\` text,
	\`type\` text,
	\`attestation_raw\` text,
	\`attestation_created_at\` integer,
	\`created_at\` integer,
	\`updated_at\` integer,
	\`_marked_for_deletion\` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX \`seeds_local_id_unique\` ON \`seeds\` (\`local_id\`);--> statement-breakpoint
CREATE TABLE \`versions\` (
	\`local_id\` text,
	\`uid\` text,
	\`seed_local_id\` text,
	\`seed_uid\` text,
	\`seed_type\` text,
	\`note\` text,
	\`created_at\` integer,
	\`updated_at\` integer,
	\`attestation_created_at\` integer,
	\`attestation_raw\` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX \`versions_local_id_unique\` ON \`versions\` (\`local_id\`);`

export const migrationSql_0001_sweet_bruce_banner = `ALTER TABLE \`schemas\` ADD \`schema_data\` text;--> statement-breakpoint
ALTER TABLE \`schemas\` ADD \`is_draft\` integer;`

export const migrationSql_0002_bitter_proudstar = `CREATE UNIQUE INDEX \`unique_schema_file_id\` ON \`models\` (\`schema_file_id\`);--> statement-breakpoint
CREATE UNIQUE INDEX \`unique_property_schema_file_id\` ON \`properties\` (\`schema_file_id\`);--> statement-breakpoint
CREATE UNIQUE INDEX \`unique_schema_schema_file_id\` ON \`schemas\` (\`schema_file_id\`);`

export const migrationSql_0003_cultured_senator_kelly = `ALTER TABLE \`models\` ADD \`is_edited\` integer;--> statement-breakpoint
ALTER TABLE \`properties\` ADD \`is_edited\` integer;--> statement-breakpoint
ALTER TABLE \`schemas\` ADD \`is_edited\` integer;`

export const migrationSql_0004_add_publisher_to_seeds = `ALTER TABLE \`seeds\` ADD \`publisher\` text;`

export const migrationSql_0005_bright_lily_hollister = `CREATE TABLE \`publish_processes\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`seed_local_id\` text NOT NULL,
	\`model_name\` text NOT NULL,
	\`schema_id\` text,
	\`status\` text NOT NULL,
	\`started_at\` integer NOT NULL,
	\`completed_at\` integer,
	\`error_message\` text,
	\`error_step\` text,
	\`error_details\` text,
	\`persisted_snapshot\` text NOT NULL,
	\`seed_id\` text,
	\`existing_seed_uid\` text,
	\`created_at\` integer,
	\`updated_at\` integer
);
--> statement-breakpoint
CREATE TABLE \`upload_processes\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`reimbursement_confirmed\` integer NOT NULL,
	\`reimbursement_transaction_id\` text,
	\`transaction_keys\` text,
	\`persisted_snapshot\` text NOT NULL,
	\`created_at\` integer,
	\`updated_at\` integer
);
`

export const migrationSql_0006_add_publisher_to_versions_and_metadata = `ALTER TABLE \`versions\` ADD \`publisher\` text;
--> statement-breakpoint
ALTER TABLE \`metadata\` ADD \`publisher\` text;
`

export const migrationSql_0007_add_required_to_properties = `ALTER TABLE \`properties\` ADD \`required\` integer DEFAULT 0;
`

export const migrationSql_0008_add_revoked_at_to_seeds = `ALTER TABLE \`seeds\` ADD \`revoked_at\` integer;
`

export const migrationSql_0009_happy_namor = `PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE \`__new_property_uids\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`uid\` text NOT NULL,
	\`property_id\` integer NOT NULL,
	FOREIGN KEY (\`property_id\`) REFERENCES \`properties\`(\`id\`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO \`__new_property_uids\`("id", "uid", "property_id") SELECT "id", "uid", "property_id" FROM \`property_uids\`;--> statement-breakpoint
DROP TABLE \`property_uids\`;--> statement-breakpoint
ALTER TABLE \`__new_property_uids\` RENAME TO \`property_uids\`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX \`property_uids_property_id_unique\` ON \`property_uids\` (\`property_id\`);--> statement-breakpoint
ALTER TABLE \`metadata\` ADD \`property_id\` integer REFERENCES properties(id);`

export const migrationSql_0010_add_arweave_l1_finalize_jobs = `CREATE TABLE \`arweave_l1_finalize_jobs\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`seed_local_id\` text NOT NULL,
	\`data_item_id\` text NOT NULL,
	\`l1_transaction_id\` text,
	\`bundle_id\` text,
	\`version_local_id\` text,
	\`item_property_name\` text,
	\`phase\` text NOT NULL,
	\`status_json\` text,
	\`error_message\` text,
	\`created_at\` integer NOT NULL,
	\`updated_at\` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX \`arweave_l1_finalize_jobs_data_item_id_unique\` ON \`arweave_l1_finalize_jobs\` (\`data_item_id\`);
`

export const migrationSql_0011_normalize_placeholder_uids = `UPDATE \`versions\` SET \`uid\` = NULL WHERE \`uid\` = 'NULL';
--> statement-breakpoint
UPDATE \`versions\` SET \`seed_uid\` = NULL WHERE \`seed_uid\` = 'NULL';
--> statement-breakpoint
UPDATE \`metadata\` SET \`uid\` = NULL WHERE \`uid\` = 'NULL';
--> statement-breakpoint
UPDATE \`metadata\` SET \`version_uid\` = NULL WHERE \`version_uid\` = 'NULL';
--> statement-breakpoint
UPDATE \`seeds\` SET \`uid\` = NULL WHERE \`uid\` = 'NULL';
`

export const migrationSql_0012_html_embedded_image_co_publish = `CREATE TABLE \`html_embedded_image_co_publish\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`parent_seed_local_id\` text NOT NULL,
	\`html_seed_local_id\` text NOT NULL,
	\`image_seed_local_id\` text NOT NULL,
	\`stable_key\` text NOT NULL,
	\`created_at\` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX \`html_embed_co_pub_parent_html_stable\` ON \`html_embedded_image_co_publish\` (\`parent_seed_local_id\`,\`html_seed_local_id\`,\`stable_key\`);
`

export const migrationSql_0013_eas_sync_processes = `CREATE TABLE \`eas_sync_processes\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`status\` text NOT NULL,
	\`started_at\` integer NOT NULL,
	\`completed_at\` integer,
	\`request_payload\` text NOT NULL,
	\`error_message\` text,
	\`error_details\` text,
	\`persisted_snapshot\` text NOT NULL,
	\`created_at\` integer,
	\`updated_at\` integer
);
`

export const migrationSql_0014_add_error_code_to_publish_processes = `ALTER TABLE \`publish_processes\` ADD \`error_code\` text;
`

export const migrationSql_0015_add_model_file_id_to_seeds = `ALTER TABLE \`seeds\` ADD \`model_file_id\` text;
--> statement-breakpoint
UPDATE \`seeds\` SET \`model_file_id\` = (
	SELECT \`models\`.\`schema_file_id\`
	FROM \`metadata\`
	INNER JOIN \`properties\` ON \`properties\`.\`id\` = \`metadata\`.\`property_id\`
	INNER JOIN \`models\` ON \`models\`.\`id\` = \`properties\`.\`model_id\`
	WHERE \`metadata\`.\`seed_local_id\` = \`seeds\`.\`local_id\`
		AND \`models\`.\`schema_file_id\` IS NOT NULL
	LIMIT 1
) WHERE \`model_file_id\` IS NULL;
`

export const migrationSql_0016_add_revoked_at_to_metadata = `ALTER TABLE \`metadata\` ADD \`revoked_at\` integer;
`

export const migrationSql_0017_add_revoked_at_to_versions = `ALTER TABLE \`versions\` ADD \`revoked_at\` integer;`

export const migrationSql_0018_add_storage_settings_to_properties = `ALTER TABLE \`properties\` ADD \`storage_type\` text;
--> statement-breakpoint
ALTER TABLE \`properties\` ADD \`local_storage_dir\` text;
--> statement-breakpoint
ALTER TABLE \`properties\` ADD \`filename_suffix\` text;
--> statement-breakpoint
UPDATE \`properties\` SET (\`storage_type\`, \`local_storage_dir\`, \`filename_suffix\`) = (
	SELECT
		CASE
			WHEN json_type(\`p\`.\`def\`, '$.storage') = 'object' THEN
				CASE WHEN json_extract(\`p\`.\`def\`, '$.storage.type') = 'ItemStorage' THEN 'ItemStorage' ELSE 'PropertyStorage' END
			ELSE json_extract(\`p\`.\`def\`, '$.storageType')
		END,
		CASE
			WHEN json_type(\`p\`.\`def\`, '$.storage') = 'object' THEN json_extract(\`p\`.\`def\`, '$.storage.path')
			ELSE json_extract(\`p\`.\`def\`, '$.localStorageDir')
		END,
		CASE
			WHEN json_type(\`p\`.\`def\`, '$.storage') = 'object' THEN json_extract(\`p\`.\`def\`, '$.storage.extension')
			ELSE json_extract(\`p\`.\`def\`, '$.filenameSuffix')
		END
	FROM (
		SELECT json_extract(
			\`schemas\`.\`schema_data\`,
			'$.models."' || \`models\`.\`name\` || '".properties."' || \`properties\`.\`name\` || '"'
		) AS \`def\`
		FROM \`models\`
		INNER JOIN \`model_schemas\` ON \`model_schemas\`.\`model_id\` = \`models\`.\`id\`
		INNER JOIN \`schemas\` ON \`schemas\`.\`id\` = \`model_schemas\`.\`schema_id\`
		WHERE \`models\`.\`id\` = \`properties\`.\`model_id\`
			AND \`models\`.\`name\` NOT LIKE '%"%'
			AND json_valid(\`schemas\`.\`schema_data\`)
			AND json_type(
				\`schemas\`.\`schema_data\`,
				'$.models."' || \`models\`.\`name\` || '".properties."' || \`properties\`.\`name\` || '"'
			) = 'object'
		ORDER BY \`schemas\`.\`id\` DESC
		LIMIT 1
	) AS \`p\`
) WHERE \`storage_type\` IS NULL
	AND \`name\` NOT LIKE '%"%'
	AND EXISTS (
		SELECT 1 FROM \`models\`
		INNER JOIN \`model_schemas\` ON \`model_schemas\`.\`model_id\` = \`models\`.\`id\`
		INNER JOIN \`schemas\` ON \`schemas\`.\`id\` = \`model_schemas\`.\`schema_id\`
		WHERE \`models\`.\`id\` = \`properties\`.\`model_id\`
			AND \`models\`.\`name\` NOT LIKE '%"%'
			AND json_valid(\`schemas\`.\`schema_data\`)
			AND json_type(
				\`schemas\`.\`schema_data\`,
				'$.models."' || \`models\`.\`name\` || '".properties."' || \`properties\`.\`name\` || '"'
			) = 'object'
	);
`

export const migrationSql_0019_add_derived_from_uid_to_metadata = `ALTER TABLE \`metadata\` ADD \`derived_from_uid\` text;
--> statement-breakpoint
UPDATE \`metadata\` SET
	\`derived_from_uid\` = (
		SELECT \`source\`.\`uid\`
		FROM \`metadata\` AS \`source\`
		WHERE \`source\`.\`version_uid\` = \`metadata\`.\`version_uid\`
			AND \`source\`.\`property_name\` = 'storageTransactionId'
			AND \`source\`.\`uid\` IS NOT NULL
			AND \`source\`.\`property_value\` = \`metadata\`.\`property_value\`
		ORDER BY COALESCE(\`source\`.\`attestation_created_at\`, \`source\`.\`created_at\`) DESC
		LIMIT 1
	),
	\`attestation_created_at\` = COALESCE(\`attestation_created_at\`, (
		SELECT \`source\`.\`attestation_created_at\`
		FROM \`metadata\` AS \`source\`
		WHERE \`source\`.\`version_uid\` = \`metadata\`.\`version_uid\`
			AND \`source\`.\`property_name\` = 'storageTransactionId'
			AND \`source\`.\`uid\` IS NOT NULL
			AND \`source\`.\`property_value\` = \`metadata\`.\`property_value\`
		ORDER BY COALESCE(\`source\`.\`attestation_created_at\`, \`source\`.\`created_at\`) DESC
		LIMIT 1
	))
WHERE \`uid\` IS NULL
	AND \`ref_value_type\` = 'file'
	AND \`version_uid\` IS NOT NULL
	AND \`derived_from_uid\` IS NULL
	AND EXISTS (
		SELECT 1
		FROM \`metadata\` AS \`source\`
		WHERE \`source\`.\`version_uid\` = \`metadata\`.\`version_uid\`
			AND \`source\`.\`property_name\` = 'storageTransactionId'
			AND \`source\`.\`uid\` IS NOT NULL
			AND \`source\`.\`property_value\` = \`metadata\`.\`property_value\`
	);
`

export const migrationSql_0020_add_pending_writes = `CREATE TABLE \`pending_writes\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`op_id\` text NOT NULL,
	\`group_id\` text,
	\`seed_local_id\` text NOT NULL,
	\`property_name\` text,
	\`kind\` text NOT NULL,
	\`value\` text,
	\`value_ref\` text,
	\`base_row_id\` text,
	\`base_uid\` text,
	\`created_at\` integer NOT NULL,
	\`tab_id\` text,
	\`status\` text NOT NULL,
	\`error\` text,
	\`attempts\` integer DEFAULT 0 NOT NULL,
	\`applied_at\` integer,
	\`result\` text,
	\`conflict\` text,
	\`conflict_resolved_at\` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX \`pending_writes_op_id_unique\` ON \`pending_writes\` (\`op_id\`);--> statement-breakpoint
CREATE INDEX \`pending_writes_drain_order\` ON \`pending_writes\` (\`status\`,\`seed_local_id\`,\`property_name\`,\`created_at\`);`

export const migrationSql_0021_add_pending_write_error_name = `ALTER TABLE \`pending_writes\` ADD \`error_name\` text;`

export const migrationSql_0022_add_read_indexes = `CREATE INDEX \`metadata_seed_local_id_property_name_idx\` ON \`metadata\` (\`seed_local_id\`,\`property_name\`);--> statement-breakpoint
CREATE INDEX \`metadata_seed_uid_idx\` ON \`metadata\` (\`seed_uid\`);--> statement-breakpoint
CREATE INDEX \`seeds_uid_idx\` ON \`seeds\` (\`uid\`);--> statement-breakpoint
CREATE INDEX \`seeds_type_idx\` ON \`seeds\` (\`type\`);--> statement-breakpoint
CREATE INDEX \`versions_seed_local_id_idx\` ON \`versions\` (\`seed_local_id\`);`

export const migrationSql_0023_add_entity_changes = `CREATE TABLE \`entity_changes\` (
	\`seq\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`tbl\` text NOT NULL,
	\`seed_local_id\` text,
	\`seed_uid\` text,
	\`property_name\` text,
	\`at\` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX \`entity_changes_at\` ON \`entity_changes\` (\`at\`);--> statement-breakpoint
CREATE TRIGGER \`entity_changes_seeds_insert\` AFTER INSERT ON \`seeds\` BEGIN
	INSERT INTO \`entity_changes\` (\`tbl\`, \`seed_local_id\`, \`seed_uid\`, \`at\`) VALUES ('seeds', NEW.\`local_id\`, NEW.\`uid\`, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;
--> statement-breakpoint
CREATE TRIGGER \`entity_changes_seeds_update\` AFTER UPDATE ON \`seeds\` BEGIN
	INSERT INTO \`entity_changes\` (\`tbl\`, \`seed_local_id\`, \`seed_uid\`, \`at\`) VALUES ('seeds', NEW.\`local_id\`, NEW.\`uid\`, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
	INSERT INTO \`entity_changes\` (\`tbl\`, \`seed_local_id\`, \`seed_uid\`, \`at\`) SELECT 'seeds', OLD.\`local_id\`, OLD.\`uid\`, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) WHERE OLD.\`local_id\` IS NOT NEW.\`local_id\` OR OLD.\`uid\` IS NOT NEW.\`uid\`;
END;
--> statement-breakpoint
CREATE TRIGGER \`entity_changes_seeds_delete\` AFTER DELETE ON \`seeds\` BEGIN
	INSERT INTO \`entity_changes\` (\`tbl\`, \`seed_local_id\`, \`seed_uid\`, \`at\`) VALUES ('seeds', OLD.\`local_id\`, OLD.\`uid\`, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;
--> statement-breakpoint
CREATE TRIGGER \`entity_changes_versions_insert\` AFTER INSERT ON \`versions\` BEGIN
	INSERT INTO \`entity_changes\` (\`tbl\`, \`seed_local_id\`, \`seed_uid\`, \`at\`) VALUES ('versions', NEW.\`seed_local_id\`, NEW.\`seed_uid\`, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;
--> statement-breakpoint
CREATE TRIGGER \`entity_changes_versions_update\` AFTER UPDATE ON \`versions\` BEGIN
	INSERT INTO \`entity_changes\` (\`tbl\`, \`seed_local_id\`, \`seed_uid\`, \`at\`) VALUES ('versions', NEW.\`seed_local_id\`, NEW.\`seed_uid\`, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
	INSERT INTO \`entity_changes\` (\`tbl\`, \`seed_local_id\`, \`seed_uid\`, \`at\`) SELECT 'versions', OLD.\`seed_local_id\`, OLD.\`seed_uid\`, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) WHERE OLD.\`seed_local_id\` IS NOT NEW.\`seed_local_id\` OR OLD.\`seed_uid\` IS NOT NEW.\`seed_uid\`;
END;
--> statement-breakpoint
CREATE TRIGGER \`entity_changes_versions_delete\` AFTER DELETE ON \`versions\` BEGIN
	INSERT INTO \`entity_changes\` (\`tbl\`, \`seed_local_id\`, \`seed_uid\`, \`at\`) VALUES ('versions', OLD.\`seed_local_id\`, OLD.\`seed_uid\`, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;
--> statement-breakpoint
CREATE TRIGGER \`entity_changes_metadata_insert\` AFTER INSERT ON \`metadata\` BEGIN
	INSERT INTO \`entity_changes\` (\`tbl\`, \`seed_local_id\`, \`seed_uid\`, \`property_name\`, \`at\`) VALUES ('metadata', NEW.\`seed_local_id\`, NEW.\`seed_uid\`, NEW.\`property_name\`, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;
--> statement-breakpoint
CREATE TRIGGER \`entity_changes_metadata_update\` AFTER UPDATE ON \`metadata\` BEGIN
	INSERT INTO \`entity_changes\` (\`tbl\`, \`seed_local_id\`, \`seed_uid\`, \`property_name\`, \`at\`) VALUES ('metadata', NEW.\`seed_local_id\`, NEW.\`seed_uid\`, NEW.\`property_name\`, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
	INSERT INTO \`entity_changes\` (\`tbl\`, \`seed_local_id\`, \`seed_uid\`, \`property_name\`, \`at\`) SELECT 'metadata', OLD.\`seed_local_id\`, OLD.\`seed_uid\`, OLD.\`property_name\`, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) WHERE OLD.\`seed_local_id\` IS NOT NEW.\`seed_local_id\` OR OLD.\`seed_uid\` IS NOT NEW.\`seed_uid\` OR OLD.\`property_name\` IS NOT NEW.\`property_name\`;
END;
--> statement-breakpoint
CREATE TRIGGER \`entity_changes_metadata_delete\` AFTER DELETE ON \`metadata\` BEGIN
	INSERT INTO \`entity_changes\` (\`tbl\`, \`seed_local_id\`, \`seed_uid\`, \`property_name\`, \`at\`) VALUES ('metadata', OLD.\`seed_local_id\`, OLD.\`seed_uid\`, OLD.\`property_name\`, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;`

export const migrationSql_0024_merge_republished_ghost_seeds = `-- A sync after an unpublish and republish inserted the old seed uid as a second seed row with no
-- versions, while the item's old version rows still record that uid in versions.seed_uid. Property
-- rows sync attached to that row move to the item, then the row is deleted.
UPDATE \`metadata\` SET \`seed_local_id\` = (
  SELECT \`v\`.\`seed_local_id\` FROM \`versions\` \`v\`
  JOIN \`seeds\` \`owner\` ON \`owner\`.\`local_id\` = \`v\`.\`seed_local_id\`
  JOIN \`seeds\` \`ghost\` ON \`ghost\`.\`uid\` = \`v\`.\`seed_uid\`
  WHERE \`ghost\`.\`local_id\` = \`metadata\`.\`seed_local_id\` AND \`owner\`.\`local_id\` != \`ghost\`.\`local_id\`
  LIMIT 1
)
WHERE \`seed_local_id\` IN (
  SELECT \`ghost\`.\`local_id\` FROM \`seeds\` \`ghost\`
  WHERE \`ghost\`.\`uid\` IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM \`versions\` WHERE \`versions\`.\`seed_local_id\` = \`ghost\`.\`local_id\`)
    AND EXISTS (
      SELECT 1 FROM \`versions\` \`v\` JOIN \`seeds\` \`owner\` ON \`owner\`.\`local_id\` = \`v\`.\`seed_local_id\`
      WHERE \`v\`.\`seed_uid\` = \`ghost\`.\`uid\` AND \`owner\`.\`local_id\` != \`ghost\`.\`local_id\`
    )
);
--> statement-breakpoint
DELETE FROM \`seeds\` WHERE \`local_id\` IN (
  SELECT \`ghost\`.\`local_id\` FROM \`seeds\` \`ghost\`
  WHERE \`ghost\`.\`uid\` IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM \`versions\` WHERE \`versions\`.\`seed_local_id\` = \`ghost\`.\`local_id\`)
    AND EXISTS (
      SELECT 1 FROM \`versions\` \`v\` JOIN \`seeds\` \`owner\` ON \`owner\`.\`local_id\` = \`v\`.\`seed_local_id\`
      WHERE \`v\`.\`seed_uid\` = \`ghost\`.\`uid\` AND \`owner\`.\`local_id\` != \`ghost\`.\`local_id\`
    )
);
`

export const migrationSql_0025_add_metadata_retract = `ALTER TABLE \`metadata\` ADD \`retract\` integer;`

export const migrationSql_0026_add_content_hash_to_schemas = `ALTER TABLE \`schemas\` ADD \`content_hash\` text;`

export const migrationSql_0027_link_metadata_property_ids = `-- Links metadata rows written without property_id to their property (decision D4: readers match
-- rows by property_id). Only rows whose seed records its model (seeds.model_file_id) are linked,
-- and only to one of that model's properties. Rows that match no property, or several, keep NULL
-- and are read by name.
--
-- First the rows whose stored name is a property's key (unique per model).
UPDATE \`metadata\` SET \`property_id\` = (
  SELECT \`p\`.\`id\` FROM \`seeds\` \`s\`
  JOIN \`models\` \`m\` ON \`m\`.\`schema_file_id\` = \`s\`.\`model_file_id\`
  JOIN \`properties\` \`p\` ON \`p\`.\`model_id\` = \`m\`.\`id\`
  WHERE \`s\`.\`local_id\` = \`metadata\`.\`seed_local_id\` AND \`p\`.\`name\` = \`metadata\`.\`property_name\`
)
WHERE \`property_id\` IS NULL AND EXISTS (
  SELECT 1 FROM \`seeds\` \`s\`
  JOIN \`models\` \`m\` ON \`m\`.\`schema_file_id\` = \`s\`.\`model_file_id\`
  JOIN \`properties\` \`p\` ON \`p\`.\`model_id\` = \`m\`.\`id\`
  WHERE \`s\`.\`local_id\` = \`metadata\`.\`seed_local_id\` AND \`p\`.\`name\` = \`metadata\`.\`property_name\`
);
--> statement-breakpoint
-- Then the other stored forms, when exactly one property matches: \`<key>Id\` for an Image, File,
-- Html or Relation, and a List of Relation's \`<singular key><Ref>Ids\` (singular as \`key\` minus a
-- trailing \`s\` or \`es\`, or \`ies\` → \`y\`; other plurals stay NULL).
UPDATE \`metadata\` SET \`property_id\` = (
  SELECT \`p\`.\`id\` FROM \`seeds\` \`s\`
  JOIN \`models\` \`m\` ON \`m\`.\`schema_file_id\` = \`s\`.\`model_file_id\`
  JOIN \`properties\` \`p\` ON \`p\`.\`model_id\` = \`m\`.\`id\`
  LEFT JOIN \`models\` \`r\` ON \`r\`.\`id\` = \`p\`.\`ref_model_id\`
  WHERE \`s\`.\`local_id\` = \`metadata\`.\`seed_local_id\` AND (
    (
      (\`p\`.\`data_type\` IN ('Image', 'File', 'Html', 'Relation') OR \`p\`.\`ref_value_type\` IN ('Image', 'File', 'Html', 'Relation'))
      AND \`p\`.\`name\` || 'Id' = \`metadata\`.\`property_name\`
    ) OR (
      \`p\`.\`data_type\` = 'List' AND \`r\`.\`name\` IS NOT NULL
      AND length(\`metadata\`.\`property_name\`) > length(\`r\`.\`name\`) + 3
      AND substr(\`metadata\`.\`property_name\`, -(length(\`r\`.\`name\`) + 3)) = \`r\`.\`name\` || 'Ids'
      AND (
        \`p\`.\`name\` IN (
          substr(\`metadata\`.\`property_name\`, 1, length(\`metadata\`.\`property_name\`) - length(\`r\`.\`name\`) - 3),
          substr(\`metadata\`.\`property_name\`, 1, length(\`metadata\`.\`property_name\`) - length(\`r\`.\`name\`) - 3) || 's',
          substr(\`metadata\`.\`property_name\`, 1, length(\`metadata\`.\`property_name\`) - length(\`r\`.\`name\`) - 3) || 'es'
        ) OR (
          substr(\`metadata\`.\`property_name\`, length(\`metadata\`.\`property_name\`) - length(\`r\`.\`name\`) - 3, 1) = 'y'
          AND \`p\`.\`name\` = substr(\`metadata\`.\`property_name\`, 1, length(\`metadata\`.\`property_name\`) - length(\`r\`.\`name\`) - 4) || 'ies'
        )
      )
    )
  )
)
WHERE \`property_id\` IS NULL AND (
  SELECT COUNT(*) FROM \`seeds\` \`s\`
  JOIN \`models\` \`m\` ON \`m\`.\`schema_file_id\` = \`s\`.\`model_file_id\`
  JOIN \`properties\` \`p\` ON \`p\`.\`model_id\` = \`m\`.\`id\`
  LEFT JOIN \`models\` \`r\` ON \`r\`.\`id\` = \`p\`.\`ref_model_id\`
  WHERE \`s\`.\`local_id\` = \`metadata\`.\`seed_local_id\` AND (
    (
      (\`p\`.\`data_type\` IN ('Image', 'File', 'Html', 'Relation') OR \`p\`.\`ref_value_type\` IN ('Image', 'File', 'Html', 'Relation'))
      AND \`p\`.\`name\` || 'Id' = \`metadata\`.\`property_name\`
    ) OR (
      \`p\`.\`data_type\` = 'List' AND \`r\`.\`name\` IS NOT NULL
      AND length(\`metadata\`.\`property_name\`) > length(\`r\`.\`name\`) + 3
      AND substr(\`metadata\`.\`property_name\`, -(length(\`r\`.\`name\`) + 3)) = \`r\`.\`name\` || 'Ids'
      AND (
        \`p\`.\`name\` IN (
          substr(\`metadata\`.\`property_name\`, 1, length(\`metadata\`.\`property_name\`) - length(\`r\`.\`name\`) - 3),
          substr(\`metadata\`.\`property_name\`, 1, length(\`metadata\`.\`property_name\`) - length(\`r\`.\`name\`) - 3) || 's',
          substr(\`metadata\`.\`property_name\`, 1, length(\`metadata\`.\`property_name\`) - length(\`r\`.\`name\`) - 3) || 'es'
        ) OR (
          substr(\`metadata\`.\`property_name\`, length(\`metadata\`.\`property_name\`) - length(\`r\`.\`name\`) - 3, 1) = 'y'
          AND \`p\`.\`name\` = substr(\`metadata\`.\`property_name\`, 1, length(\`metadata\`.\`property_name\`) - length(\`r\`.\`name\`) - 4) || 'ies'
        )
      )
    )
  )
) = 1;
`

export const migrationSql_0028_add_definition_to_properties = `ALTER TABLE \`properties\` ADD \`definition\` text;
--> statement-breakpoint
-- Backfill from the stored schema files: a property row takes the property object whose \`id\` is
-- its schema_file_id, from the newest schema version that has one. Rows no stored file names by id
-- keep NULL and read their definition from the columns alone.
UPDATE \`properties\` SET \`definition\` = (
	SELECT \`p\`.\`value\`
	FROM \`schemas\` \`s\`,
		json_each(CASE WHEN json_valid(\`s\`.\`schema_data\`) THEN \`s\`.\`schema_data\` ELSE '{}' END, '$.models') \`m\`,
		json_each(\`m\`.\`value\`, '$.properties') \`p\`
	WHERE \`m\`.\`type\` = 'object'
		AND json_type(\`m\`.\`value\`, '$.properties') = 'object'
		AND \`p\`.\`type\` = 'object'
		AND json_extract(\`p\`.\`value\`, '$.id') = \`properties\`.\`schema_file_id\`
	ORDER BY \`s\`.\`version\` DESC, \`s\`.\`id\` DESC
	LIMIT 1
) WHERE \`definition\` IS NULL AND \`schema_file_id\` IS NOT NULL;
`

export const migrationSql_0029_dedupe_chain_uids_add_unique_indexes = `-- Unique keys the writers already assume (SDK audit T9): one model_schemas link per model and
-- schema, and one seeds / versions row per attested uid (placeholder uids are left out, see
-- seedSchema/attestedUid.ts). Duplicates are merged first. The survivor is the row with local
-- children (versions for a seed, metadata for a version), then the oldest; the duplicate's
-- references move to it, columns it lacks are copied from the duplicate, and the duplicate is
-- deleted.
CREATE TABLE \`__t9_seed_merge\` (\`dup_rowid\` integer PRIMARY KEY, \`dup\` text, \`keep\` text);
--> statement-breakpoint
INSERT INTO \`__t9_seed_merge\` (\`dup_rowid\`, \`dup\`, \`keep\`)
SELECT \`rid\`, \`local_id\`, \`keep\` FROM (
  SELECT \`s\`.\`rowid\` AS \`rid\`, \`s\`.\`local_id\`,
    first_value(\`s\`.\`local_id\`) OVER \`w\` AS \`keep\`,
    row_number() OVER \`w\` AS \`rank\`
  FROM \`seeds\` \`s\`
  WHERE \`s\`.\`uid\` IS NOT NULL AND trim(\`s\`.\`uid\`) NOT IN ('', 'NULL') AND lower(trim(\`s\`.\`uid\`)) != '0x0000000000000000000000000000000000000000000000000000000000000000'
  WINDOW \`w\` AS (
    PARTITION BY \`s\`.\`uid\`
    ORDER BY (\`s\`.\`local_id\` IS NULL),
      EXISTS (SELECT 1 FROM \`versions\` \`v\` WHERE \`v\`.\`seed_local_id\` = \`s\`.\`local_id\`) DESC,
      COALESCE(\`s\`.\`created_at\`, 9223372036854775807), \`s\`.\`rowid\`
  )
)
WHERE \`rank\` > 1;
--> statement-breakpoint
UPDATE \`seeds\` SET
  \`schema_uid\` = COALESCE(\`schema_uid\`, (SELECT \`d\`.\`schema_uid\` FROM \`__t9_seed_merge\` \`m\` JOIN \`seeds\` \`d\` ON \`d\`.\`rowid\` = \`m\`.\`dup_rowid\` WHERE \`m\`.\`keep\` = \`seeds\`.\`local_id\` AND \`d\`.\`schema_uid\` IS NOT NULL LIMIT 1)),
  \`type\` = COALESCE(\`type\`, (SELECT \`d\`.\`type\` FROM \`__t9_seed_merge\` \`m\` JOIN \`seeds\` \`d\` ON \`d\`.\`rowid\` = \`m\`.\`dup_rowid\` WHERE \`m\`.\`keep\` = \`seeds\`.\`local_id\` AND \`d\`.\`type\` IS NOT NULL LIMIT 1)),
  \`model_file_id\` = COALESCE(\`model_file_id\`, (SELECT \`d\`.\`model_file_id\` FROM \`__t9_seed_merge\` \`m\` JOIN \`seeds\` \`d\` ON \`d\`.\`rowid\` = \`m\`.\`dup_rowid\` WHERE \`m\`.\`keep\` = \`seeds\`.\`local_id\` AND \`d\`.\`model_file_id\` IS NOT NULL LIMIT 1)),
  \`publisher\` = COALESCE(\`publisher\`, (SELECT \`d\`.\`publisher\` FROM \`__t9_seed_merge\` \`m\` JOIN \`seeds\` \`d\` ON \`d\`.\`rowid\` = \`m\`.\`dup_rowid\` WHERE \`m\`.\`keep\` = \`seeds\`.\`local_id\` AND \`d\`.\`publisher\` IS NOT NULL LIMIT 1)),
  \`attestation_raw\` = COALESCE(\`attestation_raw\`, (SELECT \`d\`.\`attestation_raw\` FROM \`__t9_seed_merge\` \`m\` JOIN \`seeds\` \`d\` ON \`d\`.\`rowid\` = \`m\`.\`dup_rowid\` WHERE \`m\`.\`keep\` = \`seeds\`.\`local_id\` AND \`d\`.\`attestation_raw\` IS NOT NULL LIMIT 1)),
  \`attestation_created_at\` = COALESCE(\`attestation_created_at\`, (SELECT \`d\`.\`attestation_created_at\` FROM \`__t9_seed_merge\` \`m\` JOIN \`seeds\` \`d\` ON \`d\`.\`rowid\` = \`m\`.\`dup_rowid\` WHERE \`m\`.\`keep\` = \`seeds\`.\`local_id\` AND \`d\`.\`attestation_created_at\` IS NOT NULL LIMIT 1))
WHERE \`local_id\` IN (SELECT \`keep\` FROM \`__t9_seed_merge\`);
--> statement-breakpoint
-- A property row the survivor already has (same attestation uid) is not moved.
DELETE FROM \`metadata\`
WHERE \`seed_local_id\` IN (SELECT \`dup\` FROM \`__t9_seed_merge\` WHERE \`keep\` IS NOT NULL)
  AND \`metadata\`.\`uid\` IS NOT NULL AND trim(\`metadata\`.\`uid\`) NOT IN ('', 'NULL') AND lower(trim(\`metadata\`.\`uid\`)) != '0x0000000000000000000000000000000000000000000000000000000000000000'
  AND EXISTS (
    SELECT 1 FROM \`metadata\` \`k\` JOIN \`__t9_seed_merge\` \`m\` ON \`k\`.\`seed_local_id\` = \`m\`.\`keep\`
    WHERE \`m\`.\`dup\` = \`metadata\`.\`seed_local_id\` AND \`k\`.\`uid\` = \`metadata\`.\`uid\`
  );
--> statement-breakpoint
UPDATE \`metadata\` SET \`seed_local_id\` = (SELECT \`keep\` FROM \`__t9_seed_merge\` WHERE \`dup\` = \`metadata\`.\`seed_local_id\`)
WHERE \`seed_local_id\` IN (SELECT \`dup\` FROM \`__t9_seed_merge\` WHERE \`keep\` IS NOT NULL);
--> statement-breakpoint
UPDATE \`versions\` SET \`seed_local_id\` = (SELECT \`keep\` FROM \`__t9_seed_merge\` WHERE \`dup\` = \`versions\`.\`seed_local_id\`)
WHERE \`seed_local_id\` IN (SELECT \`dup\` FROM \`__t9_seed_merge\` WHERE \`keep\` IS NOT NULL);
--> statement-breakpoint
UPDATE \`pending_writes\` SET \`seed_local_id\` = (SELECT \`keep\` FROM \`__t9_seed_merge\` WHERE \`dup\` = \`pending_writes\`.\`seed_local_id\`)
WHERE \`seed_local_id\` IN (SELECT \`dup\` FROM \`__t9_seed_merge\` WHERE \`keep\` IS NOT NULL);
--> statement-breakpoint
UPDATE \`publish_processes\` SET \`seed_local_id\` = (SELECT \`keep\` FROM \`__t9_seed_merge\` WHERE \`dup\` = \`publish_processes\`.\`seed_local_id\`)
WHERE \`seed_local_id\` IN (SELECT \`dup\` FROM \`__t9_seed_merge\` WHERE \`keep\` IS NOT NULL);
--> statement-breakpoint
UPDATE \`arweave_l1_finalize_jobs\` SET \`seed_local_id\` = (SELECT \`keep\` FROM \`__t9_seed_merge\` WHERE \`dup\` = \`arweave_l1_finalize_jobs\`.\`seed_local_id\`)
WHERE \`seed_local_id\` IN (SELECT \`dup\` FROM \`__t9_seed_merge\` WHERE \`keep\` IS NOT NULL);
--> statement-breakpoint
UPDATE \`html_embedded_image_co_publish\` SET \`image_seed_local_id\` = (SELECT \`keep\` FROM \`__t9_seed_merge\` WHERE \`dup\` = \`html_embedded_image_co_publish\`.\`image_seed_local_id\`)
WHERE \`image_seed_local_id\` IN (SELECT \`dup\` FROM \`__t9_seed_merge\` WHERE \`keep\` IS NOT NULL);
--> statement-breakpoint
UPDATE OR IGNORE \`html_embedded_image_co_publish\` SET \`parent_seed_local_id\` = (SELECT \`keep\` FROM \`__t9_seed_merge\` WHERE \`dup\` = \`html_embedded_image_co_publish\`.\`parent_seed_local_id\`)
WHERE \`parent_seed_local_id\` IN (SELECT \`dup\` FROM \`__t9_seed_merge\` WHERE \`keep\` IS NOT NULL);
--> statement-breakpoint
DELETE FROM \`html_embedded_image_co_publish\` WHERE \`parent_seed_local_id\` IN (SELECT \`dup\` FROM \`__t9_seed_merge\` WHERE \`keep\` IS NOT NULL);
--> statement-breakpoint
UPDATE OR IGNORE \`html_embedded_image_co_publish\` SET \`html_seed_local_id\` = (SELECT \`keep\` FROM \`__t9_seed_merge\` WHERE \`dup\` = \`html_embedded_image_co_publish\`.\`html_seed_local_id\`)
WHERE \`html_seed_local_id\` IN (SELECT \`dup\` FROM \`__t9_seed_merge\` WHERE \`keep\` IS NOT NULL);
--> statement-breakpoint
DELETE FROM \`html_embedded_image_co_publish\` WHERE \`html_seed_local_id\` IN (SELECT \`dup\` FROM \`__t9_seed_merge\` WHERE \`keep\` IS NOT NULL);
--> statement-breakpoint
DELETE FROM \`seeds\` WHERE \`rowid\` IN (SELECT \`dup_rowid\` FROM \`__t9_seed_merge\`);
--> statement-breakpoint
DROP TABLE \`__t9_seed_merge\`;
--> statement-breakpoint
CREATE TABLE \`__t9_version_merge\` (\`dup_rowid\` integer PRIMARY KEY, \`dup\` text, \`keep\` text);
--> statement-breakpoint
INSERT INTO \`__t9_version_merge\` (\`dup_rowid\`, \`dup\`, \`keep\`)
SELECT \`rid\`, \`local_id\`, \`keep\` FROM (
  SELECT \`v\`.\`rowid\` AS \`rid\`, \`v\`.\`local_id\`,
    first_value(\`v\`.\`local_id\`) OVER \`w\` AS \`keep\`,
    row_number() OVER \`w\` AS \`rank\`
  FROM \`versions\` \`v\`
  WHERE \`v\`.\`uid\` IS NOT NULL AND trim(\`v\`.\`uid\`) NOT IN ('', 'NULL') AND lower(trim(\`v\`.\`uid\`)) != '0x0000000000000000000000000000000000000000000000000000000000000000'
  WINDOW \`w\` AS (
    PARTITION BY \`v\`.\`uid\`
    ORDER BY (\`v\`.\`local_id\` IS NULL),
      EXISTS (SELECT 1 FROM \`metadata\` \`md\` WHERE \`md\`.\`version_local_id\` = \`v\`.\`local_id\`) DESC,
      COALESCE(\`v\`.\`created_at\`, 9223372036854775807), \`v\`.\`rowid\`
  )
)
WHERE \`rank\` > 1;
--> statement-breakpoint
UPDATE \`versions\` SET
  \`seed_uid\` = COALESCE(\`seed_uid\`, (SELECT \`d\`.\`seed_uid\` FROM \`__t9_version_merge\` \`m\` JOIN \`versions\` \`d\` ON \`d\`.\`rowid\` = \`m\`.\`dup_rowid\` WHERE \`m\`.\`keep\` = \`versions\`.\`local_id\` AND \`d\`.\`seed_uid\` IS NOT NULL LIMIT 1)),
  \`seed_type\` = COALESCE(\`seed_type\`, (SELECT \`d\`.\`seed_type\` FROM \`__t9_version_merge\` \`m\` JOIN \`versions\` \`d\` ON \`d\`.\`rowid\` = \`m\`.\`dup_rowid\` WHERE \`m\`.\`keep\` = \`versions\`.\`local_id\` AND \`d\`.\`seed_type\` IS NOT NULL LIMIT 1)),
  \`attestation_raw\` = COALESCE(\`attestation_raw\`, (SELECT \`d\`.\`attestation_raw\` FROM \`__t9_version_merge\` \`m\` JOIN \`versions\` \`d\` ON \`d\`.\`rowid\` = \`m\`.\`dup_rowid\` WHERE \`m\`.\`keep\` = \`versions\`.\`local_id\` AND \`d\`.\`attestation_raw\` IS NOT NULL LIMIT 1)),
  \`attestation_created_at\` = COALESCE(\`attestation_created_at\`, (SELECT \`d\`.\`attestation_created_at\` FROM \`__t9_version_merge\` \`m\` JOIN \`versions\` \`d\` ON \`d\`.\`rowid\` = \`m\`.\`dup_rowid\` WHERE \`m\`.\`keep\` = \`versions\`.\`local_id\` AND \`d\`.\`attestation_created_at\` IS NOT NULL LIMIT 1)),
  \`publisher\` = COALESCE(\`publisher\`, (SELECT \`d\`.\`publisher\` FROM \`__t9_version_merge\` \`m\` JOIN \`versions\` \`d\` ON \`d\`.\`rowid\` = \`m\`.\`dup_rowid\` WHERE \`m\`.\`keep\` = \`versions\`.\`local_id\` AND \`d\`.\`publisher\` IS NOT NULL LIMIT 1)),
  \`revoked_at\` = COALESCE(\`revoked_at\`, (SELECT \`d\`.\`revoked_at\` FROM \`__t9_version_merge\` \`m\` JOIN \`versions\` \`d\` ON \`d\`.\`rowid\` = \`m\`.\`dup_rowid\` WHERE \`m\`.\`keep\` = \`versions\`.\`local_id\` AND \`d\`.\`revoked_at\` IS NOT NULL LIMIT 1))
WHERE \`local_id\` IN (SELECT \`keep\` FROM \`__t9_version_merge\`);
--> statement-breakpoint
UPDATE \`metadata\` SET \`version_local_id\` = (SELECT \`keep\` FROM \`__t9_version_merge\` WHERE \`dup\` = \`metadata\`.\`version_local_id\`)
WHERE \`version_local_id\` IN (SELECT \`dup\` FROM \`__t9_version_merge\` WHERE \`keep\` IS NOT NULL);
--> statement-breakpoint
UPDATE \`arweave_l1_finalize_jobs\` SET \`version_local_id\` = (SELECT \`keep\` FROM \`__t9_version_merge\` WHERE \`dup\` = \`arweave_l1_finalize_jobs\`.\`version_local_id\`)
WHERE \`version_local_id\` IN (SELECT \`dup\` FROM \`__t9_version_merge\` WHERE \`keep\` IS NOT NULL);
--> statement-breakpoint
DELETE FROM \`versions\` WHERE \`rowid\` IN (SELECT \`dup_rowid\` FROM \`__t9_version_merge\`);
--> statement-breakpoint
DROP TABLE \`__t9_version_merge\`;
--> statement-breakpoint
DELETE FROM \`model_schemas\`
WHERE \`model_id\` IS NOT NULL AND \`schema_id\` IS NOT NULL
  AND \`id\` NOT IN (SELECT MIN(\`id\`) FROM \`model_schemas\` GROUP BY \`model_id\`, \`schema_id\`);
--> statement-breakpoint
CREATE UNIQUE INDEX \`model_schemas_model_id_schema_id_unique\` ON \`model_schemas\` (\`model_id\`,\`schema_id\`);
--> statement-breakpoint
CREATE UNIQUE INDEX \`seeds_attested_uid_unique\` ON \`seeds\` (\`uid\`) WHERE "seeds"."uid" IS NOT NULL AND trim("seeds"."uid") NOT IN ('', 'NULL') AND lower(trim("seeds"."uid")) != '0x0000000000000000000000000000000000000000000000000000000000000000';
--> statement-breakpoint
CREATE UNIQUE INDEX \`versions_attested_uid_unique\` ON \`versions\` (\`uid\`) WHERE "versions"."uid" IS NOT NULL AND trim("versions"."uid") NOT IN ('', 'NULL') AND lower(trim("versions"."uid")) != '0x0000000000000000000000000000000000000000000000000000000000000000';
`

export const migrationSql_0030_drop_property_uids = `DROP TABLE \`property_uids\`;`

export const migrationSql_0031_add_publish_attempts = `CREATE TABLE \`publish_attempts\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`publish_run_id\` text,
	\`seed_local_id\` text NOT NULL,
	\`seed_local_ids\` text NOT NULL,
	\`step\` text NOT NULL,
	\`requests\` text NOT NULL,
	\`sender\` text NOT NULL,
	\`attester\` text NOT NULL,
	\`chain_id\` integer NOT NULL,
	\`nonce_key\` text,
	\`from_block\` text,
	\`tx_hash\` text,
	\`status\` text NOT NULL,
	\`created_at\` integer NOT NULL,
	\`updated_at\` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX \`publish_attempts_status_idx\` ON \`publish_attempts\` (\`status\`);`

export const migrationSql_0032_add_publish_attempt_entry_point = `ALTER TABLE \`publish_attempts\` ADD \`entry_point\` text;`

export const migrationSql_0033_publish_attempt_attestation_uids = `ALTER TABLE \`publish_attempts\` ADD \`attestation_uids\` text;`

export const migrationSql_0034_publish_error_service = `ALTER TABLE \`publish_processes\` ADD \`error_service\` text;`

export const migrationSql_0035_add_publish_uploaded_bytes = `ALTER TABLE \`publish_processes\` ADD \`uploaded_bytes\` integer;`

// Journal JSON file
export const journalJson = `{
  "version": "7",
  "dialect": "sqlite",
  "entries": [
    {
      "idx": 0,
      "version": "6",
      "when": 1765976502903,
      "tag": "0000_married_malice",
      "breakpoints": true
    },
    {
      "idx": 1,
      "version": "6",
      "when": 1766010851770,
      "tag": "0001_sweet_bruce_banner",
      "breakpoints": true
    },
    {
      "idx": 2,
      "version": "6",
      "when": 1767621120087,
      "tag": "0002_bitter_proudstar",
      "breakpoints": true
    },
    {
      "idx": 3,
      "version": "6",
      "when": 1768415440282,
      "tag": "0003_cultured_senator_kelly",
      "breakpoints": true
    },
    {
      "idx": 4,
      "version": "6",
      "when": 1768500000000,
      "tag": "0004_add_publisher_to_seeds",
      "breakpoints": true
    },
    {
      "idx": 5,
      "version": "6",
      "when": 1772489937031,
      "tag": "0005_bright_lily_hollister",
      "breakpoints": true
    },
    {
      "idx": 6,
      "version": "6",
      "when": 1772600000000,
      "tag": "0006_add_publisher_to_versions_and_metadata",
      "breakpoints": true
    },
    {
      "idx": 7,
      "version": "6",
      "when": 1772700000000,
      "tag": "0007_add_required_to_properties",
      "breakpoints": true
    },
    {
      "idx": 8,
      "version": "6",
      "when": 1772800000000,
      "tag": "0008_add_revoked_at_to_seeds",
      "breakpoints": true
    },
    {
      "idx": 9,
      "version": "6",
      "when": 1773924021107,
      "tag": "0009_happy_namor",
      "breakpoints": true
    },
    {
      "idx": 10,
      "version": "6",
      "when": 1774000000000,
      "tag": "0010_add_arweave_l1_finalize_jobs",
      "breakpoints": true
    },
    {
      "idx": 11,
      "version": "6",
      "when": 1774100000000,
      "tag": "0011_normalize_placeholder_uids",
      "breakpoints": true
    },
    {
      "idx": 12,
      "version": "6",
      "when": 1774200000000,
      "tag": "0012_html_embedded_image_co_publish",
      "breakpoints": true
    },
    {
      "idx": 13,
      "version": "6",
      "when": 1774300000000,
      "tag": "0013_eas_sync_processes",
      "breakpoints": true
    },
    {
      "idx": 14,
      "version": "6",
      "when": 1774400000000,
      "tag": "0014_add_error_code_to_publish_processes",
      "breakpoints": true
    },
    {
      "idx": 15,
      "version": "6",
      "when": 1774500000000,
      "tag": "0015_add_model_file_id_to_seeds",
      "breakpoints": true
    },
    {
      "idx": 16,
      "version": "6",
      "when": 1774600000000,
      "tag": "0016_add_revoked_at_to_metadata",
      "breakpoints": true
    },
    {
      "idx": 17,
      "version": "6",
      "when": 1774700000000,
      "tag": "0017_add_revoked_at_to_versions",
      "breakpoints": true
    },
    {
      "idx": 18,
      "version": "6",
      "when": 1774800000000,
      "tag": "0018_add_storage_settings_to_properties",
      "breakpoints": true
    },
    {
      "idx": 19,
      "version": "6",
      "when": 1774900000000,
      "tag": "0019_add_derived_from_uid_to_metadata",
      "breakpoints": true
    },
    {
      "idx": 20,
      "version": "6",
      "when": 1792354539632,
      "tag": "0020_add_pending_writes",
      "breakpoints": true
    },
    {
      "idx": 21,
      "version": "6",
      "when": 1792414753260,
      "tag": "0021_add_pending_write_error_name",
      "breakpoints": true
    },
    {
      "idx": 22,
      "version": "6",
      "when": 1792453791787,
      "tag": "0022_add_read_indexes",
      "breakpoints": true
    },
    {
      "idx": 23,
      "version": "6",
      "when": 1792455641631,
      "tag": "0023_add_entity_changes",
      "breakpoints": true
    },
    {
      "idx": 24,
      "version": "6",
      "when": 1792576238054,
      "tag": "0024_merge_republished_ghost_seeds",
      "breakpoints": true
    },
    {
      "idx": 25,
      "version": "6",
      "when": 1792585560172,
      "tag": "0025_add_metadata_retract",
      "breakpoints": true
    },
    {
      "idx": 26,
      "version": "6",
      "when": 1792587787468,
      "tag": "0026_add_content_hash_to_schemas",
      "breakpoints": true
    },
    {
      "idx": 27,
      "version": "6",
      "when": 1792587787964,
      "tag": "0027_link_metadata_property_ids",
      "breakpoints": true
    },
    {
      "idx": 28,
      "version": "6",
      "when": 1792596417502,
      "tag": "0028_add_definition_to_properties",
      "breakpoints": true
    },
    {
      "idx": 29,
      "version": "6",
      "when": 1792596480144,
      "tag": "0029_dedupe_chain_uids_add_unique_indexes",
      "breakpoints": true
    },
    {
      "idx": 30,
      "version": "6",
      "when": 1792866514704,
      "tag": "0030_drop_property_uids",
      "breakpoints": true
    },
    {
      "idx": 31,
      "version": "6",
      "when": 1793404988926,
      "tag": "0031_add_publish_attempts",
      "breakpoints": true
    },
    {
      "idx": 32,
      "version": "6",
      "when": 1793445761265,
      "tag": "0032_add_publish_attempt_entry_point",
      "breakpoints": true
    },
    {
      "idx": 33,
      "version": "6",
      "when": 1795610708628,
      "tag": "0033_publish_attempt_attestation_uids",
      "breakpoints": true
    },
    {
      "idx": 34,
      "version": "6",
      "when": 1795881538200,
      "tag": "0034_publish_error_service",
      "breakpoints": true
    },
    {
      "idx": 35,
      "version": "6",
      "when": 1798381977952,
      "tag": "0035_add_publish_uploaded_bytes",
      "breakpoints": true
    }
  ]
}`

// Snapshot JSON file - this is large, so we'll import it dynamically if needed
// For now, we'll read it from the actual file if ?raw works, otherwise we'll need to embed it
export const snapshotJson = `{
  "version": "6",
  "dialect": "sqlite",
  "id": "03af7bb7-7f5a-4cac-8a79-92c773444520",
  "prevId": "3fa02e60-d9a0-45ad-b423-fe9dd7918580",
  "tables": {
    "appState": {
      "name": "appState",
      "columns": {
        "key": {
          "name": "key",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "value": {
          "name": "value",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "created_at": {
          "name": "created_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "updated_at": {
          "name": "updated_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        }
      },
      "indexes": {
        "appState_key_unique": {
          "name": "appState_key_unique",
          "columns": [
            "key"
          ],
          "isUnique": true
        }
      },
      "foreignKeys": {},
      "compositePrimaryKeys": {},
      "uniqueConstraints": {},
      "checkConstraints": {}
    },
    "arweave_l1_finalize_jobs": {
      "name": "arweave_l1_finalize_jobs",
      "columns": {
        "id": {
          "name": "id",
          "type": "integer",
          "primaryKey": true,
          "notNull": true,
          "autoincrement": true
        },
        "seed_local_id": {
          "name": "seed_local_id",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "data_item_id": {
          "name": "data_item_id",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "l1_transaction_id": {
          "name": "l1_transaction_id",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "bundle_id": {
          "name": "bundle_id",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "version_local_id": {
          "name": "version_local_id",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "item_property_name": {
          "name": "item_property_name",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "phase": {
          "name": "phase",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "status_json": {
          "name": "status_json",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "error_message": {
          "name": "error_message",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "created_at": {
          "name": "created_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "updated_at": {
          "name": "updated_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        }
      },
      "indexes": {
        "arweave_l1_finalize_jobs_data_item_id_unique": {
          "name": "arweave_l1_finalize_jobs_data_item_id_unique",
          "columns": [
            "data_item_id"
          ],
          "isUnique": true
        }
      },
      "foreignKeys": {},
      "compositePrimaryKeys": {},
      "uniqueConstraints": {},
      "checkConstraints": {}
    },
    "config": {
      "name": "config",
      "columns": {
        "id": {
          "name": "id",
          "type": "integer",
          "primaryKey": true,
          "notNull": true,
          "autoincrement": true
        },
        "key": {
          "name": "key",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "text": {
          "name": "text",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "json": {
          "name": "json",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "blob": {
          "name": "blob",
          "type": "blob",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        }
      },
      "indexes": {},
      "foreignKeys": {},
      "compositePrimaryKeys": {},
      "uniqueConstraints": {},
      "checkConstraints": {}
    },
    "eas_sync_processes": {
      "name": "eas_sync_processes",
      "columns": {
        "id": {
          "name": "id",
          "type": "integer",
          "primaryKey": true,
          "notNull": true,
          "autoincrement": true
        },
        "status": {
          "name": "status",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "started_at": {
          "name": "started_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "completed_at": {
          "name": "completed_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "request_payload": {
          "name": "request_payload",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "error_message": {
          "name": "error_message",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "error_details": {
          "name": "error_details",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "persisted_snapshot": {
          "name": "persisted_snapshot",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "created_at": {
          "name": "created_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "updated_at": {
          "name": "updated_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        }
      },
      "indexes": {},
      "foreignKeys": {},
      "compositePrimaryKeys": {},
      "uniqueConstraints": {},
      "checkConstraints": {}
    },
    "entity_changes": {
      "name": "entity_changes",
      "columns": {
        "seq": {
          "name": "seq",
          "type": "integer",
          "primaryKey": true,
          "notNull": true,
          "autoincrement": true
        },
        "tbl": {
          "name": "tbl",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "seed_local_id": {
          "name": "seed_local_id",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "seed_uid": {
          "name": "seed_uid",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "property_name": {
          "name": "property_name",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "at": {
          "name": "at",
          "type": "integer",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        }
      },
      "indexes": {
        "entity_changes_at": {
          "name": "entity_changes_at",
          "columns": [
            "at"
          ],
          "isUnique": false
        }
      },
      "foreignKeys": {},
      "compositePrimaryKeys": {},
      "uniqueConstraints": {},
      "checkConstraints": {}
    },
    "html_embedded_image_co_publish": {
      "name": "html_embedded_image_co_publish",
      "columns": {
        "id": {
          "name": "id",
          "type": "integer",
          "primaryKey": true,
          "notNull": true,
          "autoincrement": true
        },
        "parent_seed_local_id": {
          "name": "parent_seed_local_id",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "html_seed_local_id": {
          "name": "html_seed_local_id",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "image_seed_local_id": {
          "name": "image_seed_local_id",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "stable_key": {
          "name": "stable_key",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "created_at": {
          "name": "created_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        }
      },
      "indexes": {
        "html_embed_co_pub_parent_html_stable": {
          "name": "html_embed_co_pub_parent_html_stable",
          "columns": [
            "parent_seed_local_id",
            "html_seed_local_id",
            "stable_key"
          ],
          "isUnique": true
        }
      },
      "foreignKeys": {},
      "compositePrimaryKeys": {},
      "uniqueConstraints": {},
      "checkConstraints": {}
    },
    "metadata": {
      "name": "metadata",
      "columns": {
        "local_id": {
          "name": "local_id",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "uid": {
          "name": "uid",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "property_id": {
          "name": "property_id",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "property_name": {
          "name": "property_name",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "property_value": {
          "name": "property_value",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "schema_uid": {
          "name": "schema_uid",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "model_type": {
          "name": "model_type",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "seed_local_id": {
          "name": "seed_local_id",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "seed_uid": {
          "name": "seed_uid",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "version_local_id": {
          "name": "version_local_id",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "version_uid": {
          "name": "version_uid",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "eas_data_type": {
          "name": "eas_data_type",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "ref_value_type": {
          "name": "ref_value_type",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "ref_schema_uid": {
          "name": "ref_schema_uid",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "ref_seed_type": {
          "name": "ref_seed_type",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "ref_resolved_value": {
          "name": "ref_resolved_value",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "ref_resolved_display_value": {
          "name": "ref_resolved_display_value",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "local_storage_dir": {
          "name": "local_storage_dir",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "attestation_raw": {
          "name": "attestation_raw",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "attestation_created_at": {
          "name": "attestation_created_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "content_hash": {
          "name": "content_hash",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "created_at": {
          "name": "created_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "updated_at": {
          "name": "updated_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "publisher": {
          "name": "publisher",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "revoked_at": {
          "name": "revoked_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "derived_from_uid": {
          "name": "derived_from_uid",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "retract": {
          "name": "retract",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        }
      },
      "indexes": {
        "metadata_local_id_unique": {
          "name": "metadata_local_id_unique",
          "columns": [
            "local_id"
          ],
          "isUnique": true
        },
        "metadata_seed_local_id_property_name_idx": {
          "name": "metadata_seed_local_id_property_name_idx",
          "columns": [
            "seed_local_id",
            "property_name"
          ],
          "isUnique": false
        },
        "metadata_seed_uid_idx": {
          "name": "metadata_seed_uid_idx",
          "columns": [
            "seed_uid"
          ],
          "isUnique": false
        }
      },
      "foreignKeys": {
        "metadata_property_id_properties_id_fk": {
          "name": "metadata_property_id_properties_id_fk",
          "tableFrom": "metadata",
          "tableTo": "properties",
          "columnsFrom": [
            "property_id"
          ],
          "columnsTo": [
            "id"
          ],
          "onDelete": "no action",
          "onUpdate": "no action"
        }
      },
      "compositePrimaryKeys": {},
      "uniqueConstraints": {},
      "checkConstraints": {}
    },
    "models": {
      "name": "models",
      "columns": {
        "id": {
          "name": "id",
          "type": "integer",
          "primaryKey": true,
          "notNull": true,
          "autoincrement": true
        },
        "name": {
          "name": "name",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "schema_file_id": {
          "name": "schema_file_id",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "is_edited": {
          "name": "is_edited",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        }
      },
      "indexes": {
        "unique_schema_file_id": {
          "name": "unique_schema_file_id",
          "columns": [
            "schema_file_id"
          ],
          "isUnique": true
        }
      },
      "foreignKeys": {},
      "compositePrimaryKeys": {},
      "uniqueConstraints": {},
      "checkConstraints": {}
    },
    "properties": {
      "name": "properties",
      "columns": {
        "id": {
          "name": "id",
          "type": "integer",
          "primaryKey": true,
          "notNull": true,
          "autoincrement": true
        },
        "name": {
          "name": "name",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "data_type": {
          "name": "data_type",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "model_id": {
          "name": "model_id",
          "type": "integer",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "ref_model_id": {
          "name": "ref_model_id",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "ref_value_type": {
          "name": "ref_value_type",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "schema_file_id": {
          "name": "schema_file_id",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "is_edited": {
          "name": "is_edited",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "required": {
          "name": "required",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "storage_type": {
          "name": "storage_type",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "local_storage_dir": {
          "name": "local_storage_dir",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "filename_suffix": {
          "name": "filename_suffix",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "definition": {
          "name": "definition",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        }
      },
      "indexes": {
        "unique_name_model_id": {
          "name": "unique_name_model_id",
          "columns": [
            "name",
            "model_id"
          ],
          "isUnique": true
        },
        "unique_property_schema_file_id": {
          "name": "unique_property_schema_file_id",
          "columns": [
            "schema_file_id"
          ],
          "isUnique": true
        }
      },
      "foreignKeys": {
        "properties_model_id_models_id_fk": {
          "name": "properties_model_id_models_id_fk",
          "tableFrom": "properties",
          "tableTo": "models",
          "columnsFrom": [
            "model_id"
          ],
          "columnsTo": [
            "id"
          ],
          "onDelete": "no action",
          "onUpdate": "no action"
        },
        "properties_ref_model_id_models_id_fk": {
          "name": "properties_ref_model_id_models_id_fk",
          "tableFrom": "properties",
          "tableTo": "models",
          "columnsFrom": [
            "ref_model_id"
          ],
          "columnsTo": [
            "id"
          ],
          "onDelete": "no action",
          "onUpdate": "no action"
        }
      },
      "compositePrimaryKeys": {},
      "uniqueConstraints": {},
      "checkConstraints": {}
    },
    "model_schemas": {
      "name": "model_schemas",
      "columns": {
        "id": {
          "name": "id",
          "type": "integer",
          "primaryKey": true,
          "notNull": true,
          "autoincrement": true
        },
        "model_id": {
          "name": "model_id",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "schema_id": {
          "name": "schema_id",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        }
      },
      "indexes": {
        "model_schemas_model_id_schema_id_unique": {
          "name": "model_schemas_model_id_schema_id_unique",
          "columns": [
            "model_id",
            "schema_id"
          ],
          "isUnique": true
        }
      },
      "foreignKeys": {
        "model_schemas_model_id_models_id_fk": {
          "name": "model_schemas_model_id_models_id_fk",
          "tableFrom": "model_schemas",
          "tableTo": "models",
          "columnsFrom": [
            "model_id"
          ],
          "columnsTo": [
            "id"
          ],
          "onDelete": "no action",
          "onUpdate": "no action"
        },
        "model_schemas_schema_id_schemas_id_fk": {
          "name": "model_schemas_schema_id_schemas_id_fk",
          "tableFrom": "model_schemas",
          "tableTo": "schemas",
          "columnsFrom": [
            "schema_id"
          ],
          "columnsTo": [
            "id"
          ],
          "onDelete": "no action",
          "onUpdate": "no action"
        }
      },
      "compositePrimaryKeys": {},
      "uniqueConstraints": {},
      "checkConstraints": {}
    },
    "model_uids": {
      "name": "model_uids",
      "columns": {
        "id": {
          "name": "id",
          "type": "integer",
          "primaryKey": true,
          "notNull": true,
          "autoincrement": true
        },
        "uid": {
          "name": "uid",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "model_id": {
          "name": "model_id",
          "type": "integer",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        }
      },
      "indexes": {
        "model_uids_model_id_unique": {
          "name": "model_uids_model_id_unique",
          "columns": [
            "model_id"
          ],
          "isUnique": true
        }
      },
      "foreignKeys": {
        "model_uids_model_id_models_id_fk": {
          "name": "model_uids_model_id_models_id_fk",
          "tableFrom": "model_uids",
          "tableTo": "models",
          "columnsFrom": [
            "model_id"
          ],
          "columnsTo": [
            "id"
          ],
          "onDelete": "no action",
          "onUpdate": "no action"
        }
      },
      "compositePrimaryKeys": {},
      "uniqueConstraints": {},
      "checkConstraints": {}
    },
    "pending_writes": {
      "name": "pending_writes",
      "columns": {
        "id": {
          "name": "id",
          "type": "integer",
          "primaryKey": true,
          "notNull": true,
          "autoincrement": true
        },
        "op_id": {
          "name": "op_id",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "group_id": {
          "name": "group_id",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "seed_local_id": {
          "name": "seed_local_id",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "property_name": {
          "name": "property_name",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "kind": {
          "name": "kind",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "value": {
          "name": "value",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "value_ref": {
          "name": "value_ref",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "base_row_id": {
          "name": "base_row_id",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "base_uid": {
          "name": "base_uid",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "created_at": {
          "name": "created_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "tab_id": {
          "name": "tab_id",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "status": {
          "name": "status",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "error": {
          "name": "error",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "error_name": {
          "name": "error_name",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "attempts": {
          "name": "attempts",
          "type": "integer",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false,
          "default": 0
        },
        "applied_at": {
          "name": "applied_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "result": {
          "name": "result",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "conflict": {
          "name": "conflict",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "conflict_resolved_at": {
          "name": "conflict_resolved_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        }
      },
      "indexes": {
        "pending_writes_op_id_unique": {
          "name": "pending_writes_op_id_unique",
          "columns": [
            "op_id"
          ],
          "isUnique": true
        },
        "pending_writes_drain_order": {
          "name": "pending_writes_drain_order",
          "columns": [
            "status",
            "seed_local_id",
            "property_name",
            "created_at"
          ],
          "isUnique": false
        }
      },
      "foreignKeys": {},
      "compositePrimaryKeys": {},
      "uniqueConstraints": {},
      "checkConstraints": {}
    },
    "publish_attempts": {
      "name": "publish_attempts",
      "columns": {
        "id": {
          "name": "id",
          "type": "text",
          "primaryKey": true,
          "notNull": true,
          "autoincrement": false
        },
        "publish_run_id": {
          "name": "publish_run_id",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "seed_local_id": {
          "name": "seed_local_id",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "seed_local_ids": {
          "name": "seed_local_ids",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "step": {
          "name": "step",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "requests": {
          "name": "requests",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "sender": {
          "name": "sender",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "attester": {
          "name": "attester",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "chain_id": {
          "name": "chain_id",
          "type": "integer",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "nonce_key": {
          "name": "nonce_key",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "entry_point": {
          "name": "entry_point",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "from_block": {
          "name": "from_block",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "tx_hash": {
          "name": "tx_hash",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "attestation_uids": {
          "name": "attestation_uids",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "status": {
          "name": "status",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "created_at": {
          "name": "created_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "updated_at": {
          "name": "updated_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        }
      },
      "indexes": {
        "publish_attempts_status_idx": {
          "name": "publish_attempts_status_idx",
          "columns": [
            "status"
          ],
          "isUnique": false
        }
      },
      "foreignKeys": {},
      "compositePrimaryKeys": {},
      "uniqueConstraints": {},
      "checkConstraints": {}
    },
    "publish_processes": {
      "name": "publish_processes",
      "columns": {
        "id": {
          "name": "id",
          "type": "integer",
          "primaryKey": true,
          "notNull": true,
          "autoincrement": true
        },
        "seed_local_id": {
          "name": "seed_local_id",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "model_name": {
          "name": "model_name",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "schema_id": {
          "name": "schema_id",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "status": {
          "name": "status",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "started_at": {
          "name": "started_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "completed_at": {
          "name": "completed_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "error_message": {
          "name": "error_message",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "error_step": {
          "name": "error_step",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "error_details": {
          "name": "error_details",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "error_code": {
          "name": "error_code",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "error_service": {
          "name": "error_service",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "uploaded_bytes": {
          "name": "uploaded_bytes",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "persisted_snapshot": {
          "name": "persisted_snapshot",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "seed_id": {
          "name": "seed_id",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "existing_seed_uid": {
          "name": "existing_seed_uid",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "created_at": {
          "name": "created_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "updated_at": {
          "name": "updated_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        }
      },
      "indexes": {},
      "foreignKeys": {},
      "compositePrimaryKeys": {},
      "uniqueConstraints": {},
      "checkConstraints": {}
    },
    "schemas": {
      "name": "schemas",
      "columns": {
        "id": {
          "name": "id",
          "type": "integer",
          "primaryKey": true,
          "notNull": true,
          "autoincrement": true
        },
        "name": {
          "name": "name",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "version": {
          "name": "version",
          "type": "integer",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "schema_file_id": {
          "name": "schema_file_id",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "schema_data": {
          "name": "schema_data",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "is_draft": {
          "name": "is_draft",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "is_edited": {
          "name": "is_edited",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "content_hash": {
          "name": "content_hash",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "created_at": {
          "name": "created_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "updated_at": {
          "name": "updated_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        }
      },
      "indexes": {
        "unique_schema_schema_file_id": {
          "name": "unique_schema_schema_file_id",
          "columns": [
            "schema_file_id"
          ],
          "isUnique": true
        }
      },
      "foreignKeys": {},
      "compositePrimaryKeys": {},
      "uniqueConstraints": {},
      "checkConstraints": {}
    },
    "seeds": {
      "name": "seeds",
      "columns": {
        "local_id": {
          "name": "local_id",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "uid": {
          "name": "uid",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "schema_uid": {
          "name": "schema_uid",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "type": {
          "name": "type",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "model_file_id": {
          "name": "model_file_id",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "publisher": {
          "name": "publisher",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "attestation_raw": {
          "name": "attestation_raw",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "attestation_created_at": {
          "name": "attestation_created_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "created_at": {
          "name": "created_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "updated_at": {
          "name": "updated_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "_marked_for_deletion": {
          "name": "_marked_for_deletion",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "revoked_at": {
          "name": "revoked_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        }
      },
      "indexes": {
        "seeds_local_id_unique": {
          "name": "seeds_local_id_unique",
          "columns": [
            "local_id"
          ],
          "isUnique": true
        },
        "seeds_uid_idx": {
          "name": "seeds_uid_idx",
          "columns": [
            "uid"
          ],
          "isUnique": false
        },
        "seeds_type_idx": {
          "name": "seeds_type_idx",
          "columns": [
            "type"
          ],
          "isUnique": false
        },
        "seeds_attested_uid_unique": {
          "name": "seeds_attested_uid_unique",
          "columns": [
            "uid"
          ],
          "isUnique": true,
          "where": "\\"seeds\\".\\"uid\\" IS NOT NULL AND trim(\\"seeds\\".\\"uid\\") NOT IN ('', 'NULL') AND lower(trim(\\"seeds\\".\\"uid\\")) != '0x0000000000000000000000000000000000000000000000000000000000000000'"
        }
      },
      "foreignKeys": {},
      "compositePrimaryKeys": {},
      "uniqueConstraints": {},
      "checkConstraints": {}
    },
    "upload_processes": {
      "name": "upload_processes",
      "columns": {
        "id": {
          "name": "id",
          "type": "integer",
          "primaryKey": true,
          "notNull": true,
          "autoincrement": true
        },
        "reimbursement_confirmed": {
          "name": "reimbursement_confirmed",
          "type": "integer",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "reimbursement_transaction_id": {
          "name": "reimbursement_transaction_id",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "transaction_keys": {
          "name": "transaction_keys",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "persisted_snapshot": {
          "name": "persisted_snapshot",
          "type": "text",
          "primaryKey": false,
          "notNull": true,
          "autoincrement": false
        },
        "created_at": {
          "name": "created_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "updated_at": {
          "name": "updated_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        }
      },
      "indexes": {},
      "foreignKeys": {},
      "compositePrimaryKeys": {},
      "uniqueConstraints": {},
      "checkConstraints": {}
    },
    "versions": {
      "name": "versions",
      "columns": {
        "local_id": {
          "name": "local_id",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "uid": {
          "name": "uid",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "seed_local_id": {
          "name": "seed_local_id",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "seed_uid": {
          "name": "seed_uid",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "seed_type": {
          "name": "seed_type",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "note": {
          "name": "note",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "created_at": {
          "name": "created_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "updated_at": {
          "name": "updated_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "attestation_created_at": {
          "name": "attestation_created_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "attestation_raw": {
          "name": "attestation_raw",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "publisher": {
          "name": "publisher",
          "type": "text",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        },
        "revoked_at": {
          "name": "revoked_at",
          "type": "integer",
          "primaryKey": false,
          "notNull": false,
          "autoincrement": false
        }
      },
      "indexes": {
        "versions_local_id_unique": {
          "name": "versions_local_id_unique",
          "columns": [
            "local_id"
          ],
          "isUnique": true
        },
        "versions_seed_local_id_idx": {
          "name": "versions_seed_local_id_idx",
          "columns": [
            "seed_local_id"
          ],
          "isUnique": false
        },
        "versions_attested_uid_unique": {
          "name": "versions_attested_uid_unique",
          "columns": [
            "uid"
          ],
          "isUnique": true,
          "where": "\\"versions\\".\\"uid\\" IS NOT NULL AND trim(\\"versions\\".\\"uid\\") NOT IN ('', 'NULL') AND lower(trim(\\"versions\\".\\"uid\\")) != '0x0000000000000000000000000000000000000000000000000000000000000000'"
        }
      },
      "foreignKeys": {},
      "compositePrimaryKeys": {},
      "uniqueConstraints": {},
      "checkConstraints": {}
    }
  },
  "views": {},
  "enums": {},
  "_meta": {
    "schemas": {},
    "tables": {},
    "columns": {}
  },
  "internal": {
    "indexes": {}
  }
}`
