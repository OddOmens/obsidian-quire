// The graph's data: a space's pages and the links between them, from Obsidian's index.

import { describe, expect, it } from "vitest";
import { spaceGraph } from "../../src/organizer/graph";

describe("space graph", () => {
	it("keeps to one space, counts each pair of linked pages once, and groups pages by their top-level page", () => {
		const paths = ["Work/Roadmap.md", "Work/Roadmap/Q1.md", "Work/Notes.md", "Home/Chores.md", "Work/.hidden.md"];
		const files = paths.map((path) => ({ path }));
		const plugin = {
			app: {
				vault: { getMarkdownFiles: () => files },
				metadataCache: {
					resolvedLinks: {
						"Work/Roadmap.md": { "Work/Roadmap/Q1.md": 2, "Home/Chores.md": 1 },
						"Work/Roadmap/Q1.md": { "Work/Roadmap.md": 1 },
						"Work/Notes.md": { "Work/Roadmap.md": 1, "Work/Notes.md": 1 },
					},
				},
			},
			paths: { toQuire: (p: string) => p },
		};
		const g = spaceGraph(plugin as never, "Work");
		expect(g.nodes.map((n) => n.path).sort()).toEqual(["Work/Notes.md", "Work/Roadmap.md", "Work/Roadmap/Q1.md"]);
		expect(g.edges).toHaveLength(2);
		const byPath = Object.fromEntries(g.nodes.map((n) => [n.path, n]));
		expect(byPath["Work/Roadmap.md"].links).toBe(2);
		expect(byPath["Work/Roadmap/Q1.md"].group).toBe("Roadmap");
		expect(byPath["Work/Roadmap.md"].group).toBe("");
	});
});
