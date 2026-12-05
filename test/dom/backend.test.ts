// Local-only mode's helpers: Quire's default colours, its database CSVs and dated lines.

import { describe, expect, it } from "vitest";
import { datedLines, defaultColor } from "../../src/backend";
import { readCsv } from "../../src/local-tables";

describe("local-only helpers", () => {
	it("gives spaces the same default colour as Quire's server", () => {
		// Expected values come from Quire's Go code (server/spaces.go defaultColor).
		const fromGo: Record<string, string> = {
			Work: "#12b886",
			Home: "#82c91e",
			Recipes: "#15aabf",
			"HomeLab - Server 7060": "#f59f00",
			"Earth and weather": "#f59f00",
			"A very long space name that overflows sixty four bits": "#82c91e",
			"Café ☕": "#e64980",
			Kojionj: "#4c6ef5",
		};
		for (const [name, colour] of Object.entries(fromGo)) expect(defaultColor(name), name).toBe(colour);
	});

	it("reads Quire's database CSVs, including quoted commas, quotes and line breaks", () => {
		expect(readCsv('a,b\n"x, y","say ""hi"""\n"two\nlines",z\n')).toEqual([
			["a", "b"],
			["x, y", 'say "hi"'],
			["two\nlines", "z"],
		]);
	});

	it("finds dated lines and to-dos for the calendar, skipping code and other months", () => {
		const text = "# Plan\n- [ ] Order parts @2026-11-20\n- [x] Paid @2026-11-02\nMeeting @2026-11-05 at noon\n```\n@2026-11-07 in code\n```\nLater @2026-12-01\n";
		const events = datedLines("Work/Plan.md", "Plan", text, "2026-11-01", "2026-11-30");
		expect(events.map((e) => [e.title, e.start, e.kind, e.done, e.line])).toEqual([
			["Order parts", "2026-11-20", "task", false, 2],
			["Paid", "2026-11-02", "task", true, 3],
			["Meeting at noon", "2026-11-05", "date", undefined, 4],
		]);
	});
});
