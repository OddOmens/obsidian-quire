// Keeping a page's parts together when it's renamed or moved in Obsidian.

import { describe, expect, it, vi } from "vitest";
import { TFile, TFolder } from "obsidian";
import { namesInTarget, PageModel } from "../../src/organizer/pages";
import { PathMap } from "../../src/paths";

/** A vault holding files at these paths, whose renames are recorded. */
function vaultWith(paths: string[]) {
	const items = new Map<string, TFile>();
	for (const path of paths) items.set(path, Object.assign(new TFile(), { path, name: path.split("/").pop()! }));
	const renameFile = vi.fn(async (file: TFile, to: string) => {
		items.delete(file.path);
		Object.assign(file, { path: to, name: to.split("/").pop()! });
		items.set(to, file);
	});
	const app = { vault: { getAbstractFileByPath: (p: string) => items.get(p) ?? null }, fileManager: { renameFile } };
	const plugin = { paths: new PathMap(""), settings: { pairFolders: false } };
	return { pages: new PageModel(app as never, plugin as never), items, renameFile };
}

describe("page moves", () => {
	it("brings a database's rows and columns along when its page is renamed", async () => {
		const { pages, items } = vaultWith(["Work/Costs.md", "Work/Budget.csv", "Work/Budget.schema.json"]);
		// Obsidian has already renamed the page itself.
		await pages.followRename(items.get("Work/Costs.md")!, "Work/Budget.md");
		expect([...items.keys()].sort()).toEqual(["Work/Costs.csv", "Work/Costs.md", "Work/Costs.schema.json"]);
	});

	it("leaves other pages' files alone", async () => {
		const { pages, items, renameFile } = vaultWith(["Work/Notes.md", "Work/Budget.csv"]);
		await pages.followRename(items.get("Work/Notes.md")!, "Work/Plan.md");
		expect(renameFile).not.toHaveBeenCalled();
	});
});

describe("names for a deleted space's pages in Unorganized", () => {
	it("keeps a page's file, sub-page folder and database files together", () => {
		const names = namesInTarget(
			[
				{ name: "Budget.md", isFolder: false },
				{ name: "Budget.csv", isFolder: false },
				{ name: "Budget.schema.json", isFolder: false },
				{ name: "Budget", isFolder: true },
			],
			[],
		);
		expect(Object.fromEntries(names)).toEqual({ "Budget.md": "Budget.md", "Budget.csv": "Budget.csv", "Budget.schema.json": "Budget.schema.json", Budget: "Budget" });
	});

	it("numbers a page whose name is taken, including by a sub-page folder or in another case", () => {
		const names = namesInTarget(
			[
				{ name: "Notes.md", isFolder: false },
				{ name: "Notes", isFolder: true },
				{ name: "Plan.md", isFolder: false },
				{ name: "Ideas.md", isFolder: false },
			],
			["notes.md", "Notes 2.md", "Plan"],
		);
		expect(Object.fromEntries(names)).toEqual({ "Notes.md": "Notes 3.md", Notes: "Notes 3", "Plan.md": "Plan 2.md", "Ideas.md": "Ideas.md" });
	});
});

describe("moving a space's contents into another space", () => {
	/** A vault of folders and files built from paths; renames move items and their children. */
	function treeVault(paths: string[]) {
		const items = new Map<string, TFile | TFolder>();
		const root = Object.assign(new TFolder(), { path: "", name: "", children: [] as (TFile | TFolder)[] });
		const folderAt = (path: string): TFolder & { children: (TFile | TFolder)[] } => {
			if (path === "") return root;
			const existing = items.get(path);
			if (existing) return existing as never;
			const parent = folderAt(path.split("/").slice(0, -1).join("/"));
			const folder = Object.assign(new TFolder(), { path, name: path.split("/").pop()!, children: [] as (TFile | TFolder)[], parent });
			parent.children.push(folder);
			items.set(path, folder);
			return folder as never;
		};
		for (const path of paths) {
			if (path.endsWith("/")) {
				folderAt(path.slice(0, -1));
				continue;
			}
			const parent = folderAt(path.split("/").slice(0, -1).join("/"));
			const file = Object.assign(new TFile(), { path, name: path.split("/").pop()!, parent });
			parent.children.push(file);
			items.set(path, file);
		}
		const move = (item: TFile | TFolder, to: string) => {
			const node = item as unknown as { path: string; name: string; parent: { children: unknown[] }; children?: (TFile | TFolder)[] };
			items.delete(node.path);
			node.parent.children.splice(node.parent.children.indexOf(item), 1);
			const parent = folderAt(to.split("/").slice(0, -1).join("/"));
			Object.assign(node, { path: to, name: to.split("/").pop()!, parent });
			parent.children.push(item);
			items.set(to, item);
			for (const child of [...(node.children ?? [])]) {
				const c = child as unknown as { path: string; name: string };
				items.delete(c.path);
				c.path = `${to}/${c.name}`;
				items.set(c.path, child);
			}
		};
		const renameFile = vi.fn(async (item: TFile | TFolder, to: string) => move(item, to));
		const app = {
			vault: {
				getAbstractFileByPath: (p: string) => items.get(p) ?? null,
				getRoot: () => root,
				createFolder: async (p: string) => folderAt(p),
			},
			fileManager: { renameFile },
		};
		const plugin = { paths: new PathMap(""), settings: { pairFolders: true } };
		return { pages: new PageModel(app as never, plugin as never), items };
	}

	it("moves every page with its sub-pages, renaming clashes, and leaves the space empty", async () => {
		const { pages, items } = treeVault(["Old/Notes.md", "Old/Notes/Child.md", "Old/Budget.md", "Old/Budget.csv", "Unorganized/Notes.md"]);
		expect(await pages.moveSpaceContents("Old", "Unorganized")).toBe(true);
		const paths = [...items.keys()].filter((p) => items.get(p) instanceof TFile).sort();
		expect(paths).toEqual(["Unorganized/Budget.csv", "Unorganized/Budget.md", "Unorganized/Notes 2.md", "Unorganized/Notes 2/Child.md", "Unorganized/Notes.md"]);
	});

	it("makes the receiving space when there isn't one", async () => {
		const { pages, items } = treeVault(["Old/Plan.md"]);
		expect(await pages.moveSpaceContents("Old", "Unorganized")).toBe(true);
		expect(items.has("Unorganized/Plan.md")).toBe(true);
	});
});
