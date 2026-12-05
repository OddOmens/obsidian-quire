// @vitest-environment jsdom
// Renders Home (all spaces) in a simulated page, and checks that arranging
// it sends Quire the order and headings it shows.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { installDomHelpers } from "./obsidian-stub";
import { QuireOverviewView } from "../../src/organizer/overview";

beforeAll(() => installDomHelpers());

function fakePlugin() {
	const spaces = ["Recipes", "Work", "Home", "Vehicles"].map((name) => ({ name, description: "", color: "#6366f1", pages: 0, updated: 0 }));
	const arrangeSpaces = vi.fn(async () => spaces);
	const plugin = {
		settings: { spaceIcons: "icon" },
		state: { meta: { spaces, sections: [{ name: "Family", spaces: ["Home", "Vehicles"] }], order: {}, databases: [] } },
		pages: { localSpaces: () => ["Recipes", "Work", "Home", "Vehicles"], isDatabase: () => false },
		paths: { toQuire: (p: string) => p },
		backend: { arrangeSpaces },
		refreshViews: () => {},
		refreshSpaces: vi.fn(async () => {}),
		openOverview: () => {},
	};
	const app = { vault: { getMarkdownFiles: () => [] }, metadataCache: { on: () => ({}), unresolvedLinks: {} } };
	return { plugin, app, arrangeSpaces };
}

describe("Home", () => {
	it("shows spaces under no heading, then each section, with controls to arrange them", () => {
		const { plugin, app } = fakePlugin();
		const view = new QuireOverviewView({ app } as never, plugin as never);
		view.render();
		const el = view.contentEl;
		const grids = [...el.querySelectorAll(".quire-cards")].map((g) =>
			[...g.querySelectorAll(".quire-space-card .quire-card-title")].map((t) => t.textContent),
		);
		expect(grids).toEqual([["Recipes", "Work"], ["Home", "Vehicles"]]);
		expect([...el.querySelectorAll(".quire-section-head h3")].map((h) => h.textContent)).toEqual(["Family"]);
		expect(el.querySelector(".quire-add-section")).not.toBeNull();
		expect(el.querySelectorAll(".quire-space-card[draggable='true']").length).toBe(4);
	});

	it("saves a new heading to Quire with the spaces in order", async () => {
		const { plugin, app, arrangeSpaces } = fakePlugin();
		const view = new QuireOverviewView({ app } as never, plugin as never);
		view.render();
		(view.contentEl.querySelector(".quire-add-section") as HTMLButtonElement).click();
		await vi.waitFor(() => expect(arrangeSpaces).toHaveBeenCalled());
		expect(arrangeSpaces).toHaveBeenCalledWith(
			["Recipes", "Work", "Home", "Vehicles"],
			[
				{ name: "Family", spaces: ["Home", "Vehicles"] },
				{ name: "New section", spaces: [] },
			],
		);
	});
});
