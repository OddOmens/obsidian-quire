// Quire's page model on top of Obsidian's files.
//
// In Quire a page is `Name.md` plus, when it has sub-pages, a folder `Name/`
// beside it. Obsidian sees those as two unrelated things. This module treats
// them as one page: it builds the page tree the sidebar shows, and keeps the
// file and its folder together when either is renamed, moved or deleted.

import { normalizePath, Notice, TAbstractFile, TFile, TFolder, type App } from "obsidian";
import type QuirePlugin from "../main";
import { ATTACHMENTS_DIR, isMarkdown, isValidName, nameOf, parentOf, quirePageName, stripMd } from "../paths";
import { ConfirmModal } from "../ui/modals";

/** One page in the tree: a file, a folder of sub-pages, or both. */
export interface PageNode {
	/** Quire path without `.md`; also the sub-page folder's path. */
	base: string;
	title: string;
	file: TFile | null;
	folder: TFolder | null;
	isDatabase: boolean;
	children: PageNode[];
}

/** The space that receives a deleted space's pages when you choose to keep them. */
export const UNORGANIZED_SPACE = "Unorganized";

/**
 * Endings of the files that make up one page and must keep the page's name:
 * a database's columns, its rows, and the page itself. Longest first, so
 * "Budget.schema.json" isn't read as "Budget.schema" plus ".json".
 */
const PAGE_PART_ENDINGS = [".schema.json", ".csv", ".md"];

/** Splits a file or folder name into the name it shares with its page ("Budget") and its ending (".csv"). */
function splitPagePart(name: string, isFolder: boolean): [stem: string, ending: string] {
	if (isFolder) return [name, ""];
	const lower = name.toLowerCase();
	const known = PAGE_PART_ENDINGS.find((e) => lower.endsWith(e) && name.length > e.length);
	if (known) return [name.slice(0, -known.length), name.slice(-known.length)];
	const dot = name.lastIndexOf(".");
	return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
}

/**
 * New names for the items at the top of a space that's being emptied into
 * another space. Items that share a name (a page's file, its sub-page
 * folder, a database's rows and columns) stay together under one name. A
 * name already used in the destination, by a page or a sub-page folder,
 * gets " 2", " 3"… as Quire does. Names are compared without case, since
 * macOS and Windows treat "notes.md" and "Notes.md" as the same file.
 *
 * Returns each item's new name, keyed by its current name.
 */
export function namesInTarget(items: { name: string; isFolder: boolean }[], taken: Iterable<string>): Map<string, string> {
	const groups = new Map<string, { name: string; ending: string }[]>();
	for (const item of items) {
		const [stem, ending] = splitPagePart(item.name, item.isFolder);
		const group = groups.get(stem) ?? [];
		group.push({ name: item.name, ending });
		groups.set(stem, group);
	}

	const used = new Set([...taken].map((n) => n.toLowerCase()));
	const renamed = new Map<string, string>();
	for (const [stem, members] of groups) {
		// A page's name is taken if anything of a page by that name is there,
		// not only a file with the same ending: Quire moves a page as a whole.
		const endings = new Set(["", ...PAGE_PART_ENDINGS, ...members.map((m) => m.ending)]);
		for (let n = 1; ; n++) {
			const candidate = n === 1 ? stem : `${stem} ${n}`;
			if ([...endings].some((e) => used.has((candidate + e).toLowerCase()))) continue;
			for (const m of members) {
				renamed.set(m.name, candidate + m.ending);
				used.add((candidate + m.ending).toLowerCase());
			}
			break;
		}
	}
	return renamed;
}

/** Sorts names by a custom order first (Quire's .order.json), then alphabetically. */
export function sortByOrder<T>(items: T[], nameOf: (item: T) => string, order: string[] | undefined): T[] {
	const rank = new Map((order ?? []).map((n, i) => [n, i]));
	return [...items].sort((a, b) => {
		const ra = rank.get(nameOf(a));
		const rb = rank.get(nameOf(b));
		if (ra !== undefined && rb !== undefined) return ra - rb;
		if (ra !== undefined) return -1;
		if (rb !== undefined) return 1;
		return nameOf(a).localeCompare(nameOf(b), undefined, { numeric: true, sensitivity: "base" });
	});
}

export class PageModel {
	/**
	 * While above zero, followRename and followDelete leave vault events
	 * alone: the code making the changes handles every part of each page
	 * itself, and two movers racing on the same folder would fail or
	 * misplace it. See withoutFollowing.
	 */
	private followSuspended = 0;

	constructor(
		private readonly app: App,
		private readonly plugin: QuirePlugin,
	) {}

	private get map() {
		return this.plugin.paths;
	}

	/** The vault item at a Quire path, if any. */
	itemAt(quirePath: string): TAbstractFile | null {
		const vaultPath = quirePath === "" ? this.map.root : this.map.toVault(quirePath);
		if (vaultPath === "") return this.app.vault.getRoot();
		return this.app.vault.getAbstractFileByPath(normalizePath(vaultPath));
	}

	pageFile(base: string): TFile | null {
		const f = this.itemAt(base + ".md");
		return f instanceof TFile ? f : null;
	}

	subFolder(base: string): TFolder | null {
		const f = this.itemAt(base);
		return f instanceof TFolder ? f : null;
	}

	/** The Quire base path of a vault file or folder, or null outside the Quire folder. */
	baseOf(item: TAbstractFile): string | null {
		const q = this.map.toQuire(item.path);
		if (q === null) return null;
		return item instanceof TFile ? stripMd(q) : q;
	}

	/** Spaces present as folders here, by name. */
	localSpaces(): string[] {
		const root = this.itemAt("");
		if (!(root instanceof TFolder)) return [];
		return root.children
			.filter((c) => c instanceof TFolder && isValidName(c.name) && c.name !== ATTACHMENTS_DIR)
			.map((c) => c.name);
	}

	/** Builds the page tree of a space, or of a page's sub-pages. */
	tree(folderBase: string): PageNode[] {
		const folder = this.subFolder(folderBase);
		if (!folder) return [];
		const byName = new Map<string, PageNode>();
		const nodeFor = (name: string): PageNode => {
			let node = byName.get(name);
			if (!node) {
				const base = `${folderBase}/${name}`;
				node = { base, title: name, file: null, folder: null, isDatabase: false, children: [] };
				byName.set(name, node);
			}
			return node;
		};
		for (const child of folder.children) {
			if (!isValidName(child.name)) continue;
			if (child instanceof TFile && isMarkdown(child.name)) {
				const node = nodeFor(stripMd(child.name));
				node.file = child;
				node.isDatabase = this.isDatabase(child);
			} else if (child instanceof TFolder) {
				nodeFor(child.name).folder = child;
			}
		}
		for (const node of byName.values()) {
			if (node.folder) node.children = this.tree(node.base);
		}
		return sortByOrder([...byName.values()], (n) => n.title, this.plugin.state.meta.order[folderBase]);
	}

	isDatabase(file: TFile): boolean {
		const q = this.map.toQuire(file.path);
		if (q !== null && this.plugin.state.meta.databases.includes(q)) return true;
		return this.app.metadataCache.getFileCache(file)?.frontmatter?.database === true;
	}

	// --- Making and changing pages ---------------------------------------------

	/** A free page path under `parentBase` for a title, adding " 2", " 3"… as Quire does. */
	freePath(parentBase: string, title: string): string {
		const name = quirePageName(title);
		for (let n = 1; ; n++) {
			const candidate = `${parentBase}/${n === 1 ? name : `${name} ${n}`}`;
			if (!this.itemAt(candidate + ".md") && !this.itemAt(candidate)) return candidate;
		}
	}

	/** Creates a page under a space or another page, and opens it. */
	async createPage(parentBase: string, title: string): Promise<TFile> {
		const base = this.freePath(parentBase, title);
		await this.ensureFolder(parentBase);
		const file = await this.app.vault.create(normalizePath(this.map.toVault(base + ".md")), "");
		await this.app.workspace.getLeaf(false).openFile(file);
		return file;
	}

	/** Creates a space: a top-level folder. Sync creates it in Quire. */
	async createSpace(name: string): Promise<void> {
		const clean = quirePageName(name);
		if (this.itemAt(clean)) {
			new Notice(`There's already a space or file called "${clean}".`);
			return;
		}
		await this.ensureFolder(clean);
	}

	async ensureFolder(quirePath: string): Promise<void> {
		const target = normalizePath(this.map.toVault(quirePath));
		const parts = target.split("/");
		for (let i = 1; i <= parts.length; i++) {
			const p = parts.slice(0, i).join("/");
			if (!this.app.vault.getAbstractFileByPath(p)) await this.app.vault.createFolder(p);
		}
	}

	/**
	 * Renames or moves a page. Renaming its file (or, for a page that's only a
	 * folder, the folder) is enough: the rename handler brings the other along.
	 */
	async movePage(node: PageNode, newBase: string): Promise<void> {
		if (newBase === node.base) return;
		if (this.itemAt(newBase + ".md") || (this.itemAt(newBase) && !node.folder)) {
			new Notice(`There's already a page at ${newBase}.`);
			return;
		}
		await this.ensureFolder(parentOf(newBase));
		if (node.file) {
			await this.app.fileManager.renameFile(node.file, normalizePath(this.map.toVault(newBase + ".md")));
			// Without pairing, move the folder here so the page stays whole.
			if (!this.plugin.settings.pairFolders && node.folder) {
				await this.app.fileManager.renameFile(node.folder, normalizePath(this.map.toVault(newBase)));
			}
		} else if (node.folder) {
			await this.app.fileManager.renameFile(node.folder, normalizePath(this.map.toVault(newBase)));
		}
	}

	/** Asks, then moves a page and its sub-pages to the trash. */
	deletePage(node: PageNode): void {
		const count = node.folder ? countPages(node.folder) : 0;
		const extra = count ? ` and its ${count} sub-page${count === 1 ? "" : "s"}` : "";
		new ConfirmModal(this.app, `Delete "${node.title}"?`, `This moves the page${extra} to the trash, here and in Quire.`, "Delete", async () => {
			if (node.folder) await this.app.fileManager.trashFile(node.folder);
			if (node.file) await this.app.fileManager.trashFile(node.file);
		}).open();
	}

	/**
	 * Moves everything at the top of a space into another space (made if
	 * needed), renaming what clashes with a page already there. Each page's
	 * file, sub-page folder and database files move together. Uses
	 * Obsidian's rename, so links are updated and, when syncing, the moves
	 * are replayed in Quire and pages keep their history.
	 *
	 * Returns true when nothing is left in the space's folder (apart from
	 * Quire's hidden settings files, which Obsidian doesn't list).
	 */
	async moveSpaceContents(space: string, target: string): Promise<boolean> {
		const folder = this.subFolder(space);
		if (!folder) return true;
		await this.ensureFolder(target);
		const taken = this.subFolder(target)?.children.map((c) => c.name) ?? [];
		// A copy: each rename takes the item out of the folder's own list.
		const items = [...folder.children];
		const names = namesInTarget(
			items.map((c) => ({ name: c.name, isFolder: c instanceof TFolder })),
			taken,
		);
		await this.withoutFollowing(async () => {
			for (const item of items) {
				const name = names.get(item.name) ?? item.name;
				await this.app.fileManager.renameFile(item, normalizePath(this.map.toVault(`${target}/${name}`)));
			}
		});
		return folder.children.length === 0;
	}

	/**
	 * Runs `fn` with followRename and followDelete standing down, for code
	 * that moves or deletes every part of the pages itself. Vault events can
	 * arrive just after a rename or delete returns, so they stay off a moment
	 * longer.
	 */
	async withoutFollowing<T>(fn: () => Promise<T>): Promise<T> {
		this.followSuspended++;
		try {
			return await fn();
		} finally {
			setTimeout(() => this.followSuspended--, 500);
		}
	}

	// --- Keeping pages and their folders together -------------------------------

	/**
	 * After a rename or move in Obsidian, brings the other half of the page
	 * along: the sub-page folder when the file moved, or the file when the
	 * folder moved. A database's rows and columns files always follow.
	 */
	async followRename(item: TAbstractFile, oldVaultPath: string): Promise<void> {
		if (this.followSuspended > 0) return;
		const oldQ = this.map.toQuire(oldVaultPath);
		const newQ = this.map.toQuire(item.path);
		if (oldQ === null || newQ === null || !oldQ.includes("/")) return;
		if (item instanceof TFile && isMarkdown(item.name) && isMarkdown(oldVaultPath)) await this.moveDatabaseFiles(stripMd(oldQ), stripMd(newQ));
		if (!this.plugin.settings.pairFolders) return;

		let partner: TAbstractFile | null;
		let target: string;
		if (item instanceof TFile) {
			if (!isMarkdown(item.name) || !isMarkdown(oldVaultPath)) return;
			partner = this.subFolder(stripMd(oldQ));
			target = stripMd(newQ);
		} else {
			partner = this.pageFile(oldQ);
			target = newQ + ".md";
		}
		if (!partner || this.itemAt(target)) return;
		await this.app.fileManager.renameFile(partner, normalizePath(this.map.toVault(target)));
	}

	/**
	 * Moves a database's rows (Page.csv) and columns (Page.schema.json) to
	 * sit beside its page again after the page moved, as Quire keeps them
	 * together. Pages without them are left alone.
	 */
	private async moveDatabaseFiles(oldBase: string, newBase: string): Promise<void> {
		for (const ext of [".csv", ".schema.json"]) {
			const from = this.itemAt(oldBase + ext);
			if (!(from instanceof TFile) || this.itemAt(newBase + ext)) continue;
			await this.app.fileManager.renameFile(from, normalizePath(this.map.toVault(newBase + ext)));
		}
	}

	/**
	 * After a page file is deleted in Obsidian, deals with its sub-pages the
	 * way the settings say. Quire can't delete a page without its sub-pages,
	 * so keeping them means the page comes back on the next sync.
	 */
	async followDelete(file: TAbstractFile): Promise<void> {
		if (this.followSuspended > 0) return;
		if (!(file instanceof TFile) || !isMarkdown(file.path)) return;
		const q = this.map.toQuire(file.path);
		if (q === null || !q.includes("/")) return;
		const folder = this.subFolder(stripMd(q));
		if (!folder) return;
		const count = countPages(folder);
		if (count === 0) return;

		const trashFolder = async () => {
			if (this.subFolder(stripMd(q))) await this.app.fileManager.trashFile(folder);
		};
		switch (this.plugin.settings.deleteSubpages) {
			case "always":
				await trashFolder();
				return;
			case "never":
				return;
			case "ask":
				new ConfirmModal(
					this.app,
					`Delete the sub-pages of "${nameOf(stripMd(q))}" too?`,
					`It has ${count} sub-page${count === 1 ? "" : "s"}. In Quire a page can't be deleted without its sub-pages, so if you keep them, the page itself comes back on the next sync.`,
					"Delete sub-pages",
					trashFolder,
					undefined,
					"Keep them",
				).open();
		}
	}
}

/** How many Markdown files a folder holds, at any depth. */
export function countPages(folder: TFolder): number {
	let n = 0;
	for (const child of folder.children) {
		if (child instanceof TFile && isMarkdown(child.name)) n++;
		else if (child instanceof TFolder) n += countPages(child);
	}
	return n;
}
