import { describe, expect, it } from "vitest";
import { planPages, type PageAction } from "../src/sync/planner";

const P = "Space/Page.md";

/** Plans a single page from its base, local and remote revs. */
function plan(b?: string, l?: string, r?: string): PageAction | undefined {
	const base: Record<string, string> = b ? { [P]: b } : {};
	const local = new Map(l ? [[P, l]] : []);
	const remote = new Map(r ? [[P, r]] : []);
	return planPages({ base, local, remote })[0];
}

describe("planPages", () => {
	it("does nothing when nothing changed", () => {
		expect(plan("a", "a", "a")).toBeUndefined();
	});

	it("pushes a new local page and pulls a new remote one", () => {
		expect(plan(undefined, "a", undefined)).toEqual({ kind: "push", path: P, baseRev: "" });
		expect(plan(undefined, undefined, "a")).toEqual({ kind: "pull", path: P });
	});

	it("adopts a page that's identical on both sides", () => {
		expect(plan(undefined, "a", "a")).toEqual({ kind: "adopt", path: P, rev: "a" });
		expect(plan("x", "a", "a")).toEqual({ kind: "adopt", path: P, rev: "a" });
	});

	it("pushes local edits against the base rev", () => {
		expect(plan("a", "b", "a")).toEqual({ kind: "push", path: P, baseRev: "a" });
	});

	it("pulls remote edits", () => {
		expect(plan("a", "a", "b")).toEqual({ kind: "pull", path: P });
	});

	it("propagates deletes only when the other side is unchanged", () => {
		expect(plan("a", undefined, "a")).toEqual({ kind: "deleteRemote", path: P });
		expect(plan("a", "a", undefined)).toEqual({ kind: "deleteLocal", path: P });
	});

	it("keeps edits over deletes", () => {
		expect(plan("a", undefined, "b")).toEqual({ kind: "pull", path: P });
		expect(plan("a", "b", undefined)).toEqual({ kind: "push", path: P, baseRev: "" });
	});

	it("merges when both sides edited", () => {
		expect(plan("a", "b", "c")).toEqual({ kind: "merge", path: P, baseRev: "a" });
		expect(plan(undefined, "b", "c")).toEqual({ kind: "merge", path: P, baseRev: "" });
	});

	it("forgets a page gone on both sides", () => {
		expect(plan("a", undefined, undefined)).toEqual({ kind: "forget", path: P });
	});

	it("skips pages with an open conflict", () => {
		const actions = planPages({ base: {}, local: new Map([[P, "a"]]), remote: new Map(), skip: new Set([P]) });
		expect(actions).toEqual([]);
	});
});
