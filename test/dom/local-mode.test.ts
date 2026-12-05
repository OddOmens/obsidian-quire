// Local-only mode: Quire's files in the vault stand in for the server.

import { describe, expect, it } from "vitest";
import { TFile, TFolder } from "./obsidian-stub";
import { FilesBackend } from "../../src/backend";
import { PathMap } from "../../src/paths";

/** An in-memory vault: folders and pages in Obsidian's index, plus hidden files on "disk". */
function fakeVault(paths: string[], disk: Record<string, string>) {
	const root = Object.assign(Object.create(TFolder.prototype), { path: "/", name: "", children: [] as unknown[] });
	const byPath = new Map<string, unknown>([["", root]]);
	const folder = (path: string): { children: unknown[] } => {
		if (byPath.has(path)) return byPath.get(path) as { children: unknown[] };
		const parentPath = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
		const f = Object.assign(Object.create(TFolder.prototype), { path, name: path.split("/").pop(), children: [] });
		folder(parentPath).children.push(f);
		byPath.set(path, f);
		return f;
	};
	for (const p of paths) {
		const parentPath = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
		const f = Object.assign(Object.create(TFile.prototype), { path: p, name: p.split("/").pop(), extension: p.split(".").pop() });
		folder(parentPath).children.push(f);
		byPath.set(p, f);
	}
	const files = { ...disk };
	const app = {
		vault: {
			getRoot: () => root,
			getAbstractFileByPath: (p: string) => byPath.get(p) ?? null,
			getMarkdownFiles: () => paths.filter((p) => p.endsWith(".md")).map((p) => byPath.get(p)),
			adapter: {
				exists: async (p: string) => p in files,
				read: async (p: string) => files[p],
				write: async (p: string, data: string) => void (files[p] = data),
			},
			cachedRead: async () => "",
		},
		metadataCache: { getFileCache: () => null },
	};
	return { app, files, folder };
}

function plugin(app: unknown, tree: (folder: string) => { title: string }[] = () => []) {
	return { app, paths: new PathMap(""), state: { meta: { spaces: [], sections: [], order: {}, databases: [] }, metaDirty: [] as string[] }, pages: { tree } };
}

describe("local-only mode", () => {
	it("reads spaces, colours, icons, order and headings from Quire's files", async () => {
		const { app } = fakeVault(["Work/Plan.md", "Home/Chores.md", "Recipes/Soup.md", "attachments/x.png"], {
			".order.json": '["Work", "Home"]',
			".sections.json": '[{"name": "Family", "spaces": ["Home", "Gone"]}]',
			"Work/.space.json": '{"description": "Projects", "color": "#7950F2", "icon": "briefcase"}',
			"Work/.order.json": '["Plan"]',
		});
		const p = plugin(app);
		await new FilesBackend(p as never).refreshMeta();
		const meta = p.state.meta as { spaces: { name: string; color: string; icon?: string; description: string; section?: string }[]; sections: unknown; order: unknown };
		// Listed spaces first, the rest alphabetically; attachments/ isn't a space.
		expect(meta.spaces.map((s) => s.name)).toEqual(["Work", "Home", "Recipes"]);
		expect(meta.spaces[0]).toMatchObject({ description: "Projects", color: "#7950f2", icon: "briefcase" });
		// A space without .space.json gets Quire's default colour.
		expect(meta.spaces[1].color).toBe("#82c91e");
		expect(meta.spaces[1].section).toBe("Family");
		expect(meta.sections).toEqual([{ name: "Family", spaces: ["Home"] }]);
		expect(meta.order).toEqual({ Work: ["Plan"] });
	});

	it("saves space settings, the order of spaces and headings, and page order in Quire's format", async () => {
		const { app, files } = fakeVault(["Work/A.md", "Work/B.md", "Work/C.md", "Home/X.md"], {});
		const p = plugin(app, () => [{ title: "A" }, { title: "B" }, { title: "C" }]);
		const backend = new FilesBackend(p as never);

		await backend.updateSpace("Work", { description: "  Projects   and plans ", color: "#12B886", icon: "briefcase" });
		expect(JSON.parse(files["Work/.space.json"])).toEqual({ description: "Projects and plans", color: "#12b886", icon: "briefcase" });
		await backend.updateSpace("Work", { icon: "" });
		expect(JSON.parse(files["Work/.space.json"])).toEqual({ description: "Projects and plans", color: "#12b886" });

		await backend.arrangeSpaces(["Home", "Work"], [{ name: "Jobs", spaces: ["Work"] }]);
		expect(JSON.parse(files[".order.json"])).toEqual(["Home", "Work"]);
		expect(JSON.parse(files[".sections.json"])).toEqual([{ name: "Jobs", spaces: ["Work"] }]);

		await backend.reorderPage("Work/C", "Work/A");
		expect(JSON.parse(files["Work/.order.json"])).toEqual(["C", "A", "B"]);
		await backend.reorderPage("Work/A", "");
		expect(JSON.parse(files["Work/.order.json"])).toEqual(["B", "C", "A"]);
		// Remembered, so a later sync with Quire sends the new order.
		expect(p.state.metaDirty).toEqual(["order:Work"]);
	});
});
