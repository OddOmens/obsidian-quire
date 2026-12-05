// The rules for syncing Quire's settings: one fixed form per setting, and
// which side wins.

import { describe, expect, it } from "vitest";
import { canonicalArrangement, canonicalOrder, canonicalSpace, defaultColor, naturalCompare, planMeta } from "../src/sync/meta";

describe("Quire's natural order", () => {
	it("ignores case and compares numbers by value, as Quire's server does", () => {
		expect(["Page 10", "page 2", "Page 1", "Alpha", "beta"].sort(naturalCompare)).toEqual(["Alpha", "beta", "Page 1", "page 2", "Page 10"]);
		expect(naturalCompare("a01", "a1")).toBe(0);
	});
});

describe("settings in one fixed form", () => {
	const spaces = new Set(["Animals", "Plants", "Work"]);

	it("treats natural order with no headings as Quire's default", () => {
		expect(canonicalArrangement(null, null, spaces)).toBeUndefined();
		expect(canonicalArrangement(["Animals", "Plants", "Work"], [], spaces)).toBeUndefined();
	});

	it("keeps headings, even empty ones, and drops spaces that aren't on both sides", () => {
		const value = canonicalArrangement(["Work", "Gone"], [{ name: "Knowledge", spaces: ["Plants", "Animals", "Gone"] }, { name: "Later", spaces: [] }], spaces);
		expect(JSON.parse(value!)).toEqual({ order: ["Work"], sections: [{ name: "Knowledge", spaces: ["Plants", "Animals"] }, { name: "Later", spaces: [] }] });
	});

	it("gives the same form whether the order lists sectioned spaces or not", () => {
		const sections = [{ name: "Knowledge", spaces: ["Animals"] }];
		expect(canonicalArrangement(["Work", "Plants", "Animals"], sections, spaces)).toBe(canonicalArrangement(["Work", "Plants"], sections, spaces));
	});

	it("treats a space at its default colour with no icon or description as Quire's default", () => {
		expect(canonicalSpace("Work", null)).toBeUndefined();
		expect(canonicalSpace("Work", { description: "", color: defaultColor("Work") })).toBeUndefined();
		expect(JSON.parse(canonicalSpace("Work", { description: "  My   work ", color: "#FA5252", icon: "briefcase" })!)).toEqual({ description: "My work", color: "#fa5252", icon: "briefcase" });
		// A bad colour or icon is replaced or dropped, as Quire does.
		expect(canonicalSpace("Work", { color: "red", icon: "Not An Icon" })).toBeUndefined();
	});

	it("limits a page order to pages on both sides", () => {
		expect(canonicalOrder(["B", "Gone", "A", "B"], new Set(["A", "B"]))).toBe(JSON.stringify(["B", "A"]));
		expect(canonicalOrder(["Gone"], new Set(["A"]))).toBeUndefined();
	});
});

describe("planning settings", () => {
	const plan = (b?: string, l?: string, r?: string) => planMeta(b ? { k: b } : {}, new Map([["k", l]]), new Map([["k", r]]), ["k"])[0];

	it("sends a change made only here", () => {
		expect(plan("a", "b", "a")).toEqual({ kind: "push", key: "k", value: "b" });
	});

	it("brings in a change made only in Quire", () => {
		expect(plan("a", "a", "b")).toEqual({ kind: "pull", key: "k", value: "b", overrode: false });
	});

	it("keeps Quire's version when both changed it, and says so", () => {
		expect(plan("a", "b", "c")).toEqual({ kind: "pull", key: "k", value: "c", overrode: true });
	});

	it("never synced: sends what's set here when Quire has the default, and keeps Quire's when both are set", () => {
		expect(plan(undefined, "b", undefined)).toEqual({ kind: "push", key: "k", value: "b" });
		expect(plan(undefined, undefined, "c")).toEqual({ kind: "pull", key: "k", value: "c", overrode: false });
		expect(plan(undefined, "b", "c")).toEqual({ kind: "pull", key: "k", value: "c", overrode: true });
	});

	it("does nothing when both agree, and remembers what they agree on", () => {
		expect(plan("a", "a", "a")).toBeUndefined();
		expect(plan("a", "b", "b")).toEqual({ kind: "adopt", key: "k", value: "b" });
		expect(plan("a", undefined, undefined)).toEqual({ kind: "adopt", key: "k", value: undefined });
	});
});
