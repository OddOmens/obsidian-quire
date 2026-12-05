// @vitest-environment jsdom
// The space switcher drop-down: avatars, headings, the current space, actions.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { installDomHelpers } from "./obsidian-stub";
import { openSpaceMenu } from "../../src/organizer/space-menu";

beforeAll(() => installDomHelpers());

describe("space menu", () => {
	it("lists spaces with avatars under their headings, ticks the current one, and switches on click", () => {
		const spaces = ["Recipes", "Work", "Home", "Vehicles"].map((name) => ({ name, description: "", color: "#f97316", icon: name === "Work" ? "briefcase" : undefined, pages: 0, updated: 0 }));
		const plugin = { state: { meta: { spaces, sections: [{ name: "Family", spaces: ["Home", "Vehicles"] }] } } };
		const anchor = document.body.createDiv();
		const actions = { showSpace: vi.fn(), allSpaces: vi.fn(), newSpace: vi.fn(), arrange: vi.fn(), settings: vi.fn(), trash: vi.fn() };
		openSpaceMenu(plugin as never, anchor, ["Recipes", "Work", "Home", "Vehicles"], "Work", actions);

		const menu = document.querySelector(".quire-space-menu")!;
		expect([...menu.querySelectorAll(".quire-space-menu-heading")].map((h) => h.textContent)).toEqual(["Spaces", "Family"]);
		const rows = [...menu.querySelectorAll(".quire-space-menu-item.is-space")];
		expect(rows.map((r) => r.querySelector(".quire-space-menu-label")!.textContent)).toEqual(["Recipes", "Work", "Home", "Vehicles"]);
		expect(rows.every((r) => r.querySelector(".quire-avatar"))).toBe(true);
		expect(rows[1].querySelector(".quire-space-menu-check")).not.toBeNull();
		expect(menu.textContent).toContain("Work settings…");

		(rows[2] as HTMLElement).click();
		expect(actions.showSpace).toHaveBeenCalledWith("Home");
		expect(document.querySelector(".quire-space-menu")).toBeNull();
	});

	it("offers to delete the current space, marked as a warning", () => {
		const plugin = { state: { meta: { spaces: [], sections: [] } } };
		const deleteSpace = vi.fn();
		openSpaceMenu(plugin as never, document.body.createDiv(), ["A", "B"], "B", { showSpace: vi.fn(), allSpaces: vi.fn(), newSpace: vi.fn(), arrange: vi.fn(), settings: vi.fn(), deleteSpace });
		const row = [...document.querySelectorAll<HTMLElement>(".quire-space-menu-item")].find((r) => r.textContent === "Delete B…")!;
		expect(row.classList.contains("is-warning")).toBe(true);
		row.click();
		expect(deleteSpace).toHaveBeenCalledWith("B");
	});

	it("closes on Escape", () => {
		const plugin = { state: { meta: { spaces: [], sections: [] } } };
		openSpaceMenu(plugin as never, document.body.createDiv(), ["A"], "A", { showSpace: vi.fn(), allSpaces: vi.fn(), newSpace: vi.fn(), arrange: vi.fn(), settings: vi.fn(), trash: vi.fn() });
		document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
		expect(document.querySelector(".quire-space-menu")).toBeNull();
	});
});
