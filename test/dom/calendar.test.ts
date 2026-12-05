// @vitest-environment jsdom
// Renders the calendar view in a simulated page against a real Quire server.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { UnreachableError } from "../../src/api/client";
import { installDomHelpers } from "./obsidian-stub";
import { QuireCalendarView } from "../../src/organizer/calendar";
import { signIn, startQuire, type QuireServer } from "../server/harness";

let server: QuireServer;

/** Obsidian's View.open isn't in its public typings; the stand-in implements it. */
function openLikeObsidian(view: unknown, tab: HTMLElement): Promise<void> {
	return (view as { open(el: HTMLElement): Promise<void> }).open(tab);
}

beforeAll(async () => {
	installDomHelpers();
	server = await startQuire();
});
afterAll(async () => server?.stop());

describe("calendar view", () => {
	it("shows this month's dated lines from Quire", async () => {
		const client = await signIn(server.url);
		await client.createSpace("Home");
		const today = new Date();
		const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-15`;
		await client.saveNote("Home/Chores.md", `- [ ] Fix the gutter @${iso}\n`, "");

		const plugin = { backend: { remote: true, calendar: async (from: string, to: string) => ({ events: await client.calendar(from, to) }) }, settings: { weekStart: "monday" }, paths: { toVault: (p: string) => p } };
		const view = new QuireCalendarView({ app: {} } as never, plugin as never);
		// Open it the way Obsidian does: attach to a tab, then start it.
		const tab = document.body.createDiv();
		await openLikeObsidian(view, tab);
		const el = view.contentEl;
		expect(el.isConnected).toBe(true);
		// The grid is there at once, before any events arrive.
		expect(el.querySelectorAll(".quire-calendar-day").length).toBeGreaterThanOrEqual(28);
		await vi.waitFor(() => expect([...el.querySelectorAll(".quire-calendar-event")].map((e) => e.textContent).join("|")).toContain("Fix the gutter"));
	});

	it("shows the month grid even when Quire can't be reached", async () => {
		const backend = { remote: true, calendar: async () => Promise.reject(new UnreachableError("offline")) };
		const view = new QuireCalendarView({ app: {} } as never, { backend, settings: { weekStart: "sunday" }, paths: { toVault: (p: string) => p } } as never);
		await openLikeObsidian(view, document.body.createDiv());
		expect(view.contentEl.querySelectorAll(".quire-calendar-day").length).toBeGreaterThanOrEqual(28);
		// Weeks can start on Sunday.
		expect(view.contentEl.querySelector(".quire-calendar-head")?.textContent).toBe("Sun");
		await vi.waitFor(() => expect(view.contentEl.textContent).toContain("Can't reach Quire"));
	});
});
