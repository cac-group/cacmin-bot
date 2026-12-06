/**
 * Migration 019: record who added a global restriction.
 *
 * Global restrictions were previously anonymous in the database; the actor
 * existed only in the log stream. Add `created_by` so `/viewactions` can show
 * provenance. Existing rows stay NULL because their actor is not recoverable
 * from the database alone.
 */

import type { SqliteDatabase } from "../sqlite";
import { logger } from "../utils/logger";

interface MigrationResult {
	success: boolean;
	errors: string[];
}

/** Check whether migration 019 has already completed. */
export function isMigrationApplied(db: SqliteDatabase): boolean {
	try {
		const row = db
			.prepare(
				"SELECT value FROM system_state WHERE key = 'migration_019_global_action_creator'",
			)
			.get() as { value: string } | undefined;
		return row?.value === "completed";
	} catch {
		return false;
	}
}

/** Add `created_by` to `global_restrictions` if it is missing. */
export function runMigration(db: SqliteDatabase): MigrationResult {
	const result: MigrationResult = { success: false, errors: [] };
	if (isMigrationApplied(db)) {
		result.success = true;
		return result;
	}

	try {
		db.exec("BEGIN TRANSACTION");
		const columns = db
			.prepare("PRAGMA table_info(global_restrictions)")
			.all() as Array<{ name: string }>;
		if (!columns.some((column) => column.name === "created_by")) {
			db.exec("ALTER TABLE global_restrictions ADD COLUMN created_by INTEGER");
		}
		db.prepare(
			`INSERT OR REPLACE INTO system_state (key, value, updated_at)
			 VALUES ('migration_019_global_action_creator', 'completed', strftime('%s', 'now'))`,
		).run();
		db.exec("COMMIT");
		result.success = true;
		logger.info("Migration 019 completed: global restriction creator recorded");
	} catch (error) {
		try {
			db.exec("ROLLBACK");
		} catch {
			// BEGIN itself may have failed; nothing to roll back.
		}
		result.errors.push(String(error));
		logger.error("Migration 019 failed, rolled back", { error });
	}

	return result;
}
