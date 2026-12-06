import { describe, expect, it, vi } from "vitest";
import { execute, query } from "../../src/database";
import {
	buildGlobalActionKeyboard,
	formatGlobalActions,
	registerActionHandlers,
} from "../../src/handlers/actions";
import type { GlobalAction } from "../../src/types";
import { createAdminContext } from "../helpers/mockContext";

const actions: GlobalAction[] = [
	{
		id: 1,
		restriction: "no_specific_gif",
		restrictedAction: "AgAD7AYAAkUC7FM",
		createdAt: 1789715007,
		createdBy: 1705203106,
		createdByUsername: "BasementNodes",
	},
];

describe("global action views", () => {
	it("renders the friendly label, stored action, timestamp, and creator", () => {
		const text = formatGlobalActions(actions);
		expect(text).toContain("banned gif");
		expect(text).toContain("AgAD7AYAAkUC7FM");
		expect(text).toContain("2026-09-18 07:03 UTC");
		expect(text).toContain("@BasementNodes (1705203106)");
	});

	it("only exposes removal buttons to admins", () => {
		const adminKeyboard = buildGlobalActionKeyboard(actions, true);
		expect(adminKeyboard.inline_keyboard[0][0].callback_data).toBe("rmact_1");
		expect(buildGlobalActionKeyboard(actions, false)).toEqual({
			inline_keyboard: [],
		});
	});
});

describe("removeaction", () => {
	const restriction = "unit_removeaction";

	function clear(): void {
		execute("DELETE FROM global_restrictions WHERE restriction = ?", [
			restriction,
		]);
	}

	function handler() {
		const commands = new Map<string, (ctx: unknown) => Promise<unknown>>();
		const bot = {
			command: vi.fn((name: string, ...handlers: unknown[]) => {
				commands.set(
					name,
					handlers[handlers.length - 1] as (ctx: unknown) => Promise<unknown>,
				);
			}),
			action: vi.fn(),
		};
		registerActionHandlers(bot as never);
		return commands.get("removeaction")!;
	}

	it("removes one exact action and then the remaining type", async () => {
		clear();
		execute(
			"INSERT INTO global_restrictions (restriction, restricted_action) VALUES (?, ?), (?, ?)",
			[restriction, "one", restriction, "two"],
		);
		const remove = handler();

		await remove(
			createAdminContext({
				messageText: `/removeaction ${restriction} one`,
			}),
		);
		expect(
			query<{ action: string }>(
				"SELECT restricted_action AS action FROM global_restrictions WHERE restriction = ? ORDER BY restricted_action",
				[restriction],
			).map((row) => row.action),
		).toEqual(["two"]);

		await remove(
			createAdminContext({ messageText: `/removeaction ${restriction}` }),
		);
		expect(
			query("SELECT id FROM global_restrictions WHERE restriction = ?", [
				restriction,
			]),
		).toEqual([]);
		clear();
	});
});
