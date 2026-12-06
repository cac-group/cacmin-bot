import { afterEach, describe, expect, it } from "vitest";
import { execute, get, query } from "../../src/database";
import { releaseUserMutes } from "../../src/commands/moderation";
import { RateLimitService } from "../../src/services/rateLimitService";
import { createMockContext } from "../helpers/mockContext";

const USER = 990123;

function cleanup(): void {
	execute("DELETE FROM user_rate_limit_usage WHERE user_id = ?", [USER]);
	execute("DELETE FROM user_rate_limit_mutes WHERE user_id = ?", [USER]);
	execute("DELETE FROM user_rate_limits WHERE user_id = ?", [USER]);
	execute("DELETE FROM jail_events WHERE user_id = ?", [USER]);
	execute("DELETE FROM jailings WHERE user_id = ?", [USER]);
	execute("DELETE FROM user_rejoin_cooldowns WHERE user_id = ?", [USER]);
	execute("DELETE FROM users WHERE id IN (?, ?)", [USER, 456]);
}

describe("releaseUserMutes", () => {
	afterEach(cleanup);

	it("clears DB mute state even when the Telegram restore throws", async () => {
		execute(
			"INSERT OR IGNORE INTO users (id, username, role, muted_until) VALUES (?, ?, 'pleb', ?)",
			[USER, "unmute_target", Math.floor(Date.now() / 1000) + 3600],
		);
		execute(
			"INSERT OR IGNORE INTO users (id, username, role) VALUES (?, ?, 'admin')",
			[456, "unmute_admin"],
		);
		RateLimitService.setLimits(USER, 10);
		RateLimitService.admitMessage(USER, 1, 5);
		const ctx = createMockContext({ userId: 123, chatType: "supergroup" });

		const result = await releaseUserMutes(ctx as never, USER, 456);

		expect(result.hadBotMute).toBe(true);
		expect(result.restored).toBe(false);
		expect(get<{ muted_until: number | null }>(
			"SELECT muted_until FROM users WHERE id = ?",
			[USER],
		)?.muted_until).toBeNull();
		expect(
			query("SELECT id FROM user_rate_limit_usage WHERE user_id = ?", [USER]),
		).toEqual([]);
		expect(
			query("SELECT user_id FROM user_rate_limit_mutes WHERE user_id = ?", [
				USER,
			]),
		).toEqual([]);
	});
});
