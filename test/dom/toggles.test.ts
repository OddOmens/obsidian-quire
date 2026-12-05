// Finding Quire's toggles (<details>) in a page, as reading view redraws them.

import { describe, expect, it } from "vitest";
import { findToggles } from "../../src/render/toggles";

describe("toggles", () => {
	it("finds a toggle as Quire writes it, with its summary and content lines", () => {
		const lines = "Intro\n\n<details>\n<summary>More</summary>\n\nHidden **text**\n\n</details>\n\nOutro".split("\n");
		expect(findToggles(lines)).toEqual([{ open: 2, close: 7, initiallyOpen: false, summary: "More", contentStart: 4 }]);
	});

	it("handles open toggles, heading summaries, nesting and code blocks", () => {
		const lines = [
			"<details open>",
			"<summary><h2>Outer</h2></summary>",
			"",
			"<details>",
			"<summary>Inner</summary>",
			"",
			"deep",
			"",
			"</details>",
			"",
			"```html",
			"<details>",
			"```",
			"",
			"</details>",
		];
		const [outer] = findToggles(lines);
		expect(outer).toEqual({ open: 0, close: 14, initiallyOpen: true, summary: "<h2>Outer</h2>", contentStart: 2 });
		// Inside the outer one, the inner toggle is found when its content is drawn.
		expect(findToggles(lines, outer.contentStart, outer.close)).toEqual([{ open: 3, close: 8, initiallyOpen: false, summary: "Inner", contentStart: 5 }]);
	});

	it("matches the toggle the / menu writes", () => {
		const lines = "<details>\n<summary>Toggle</summary>\n\n\n</details>".split("\n");
		expect(findToggles(lines)).toHaveLength(1);
	});
});
