// The sync engine's LocalStore and BaseStore, implemented on Obsidian's vault.

import { normalizePath, TextFileView, TFile, TFolder, type App, type TAbstractFile } from "obsidian";
import { ATTACHMENTS_DIR, isAttachment, isSyncablePage, isValidName, parentOf, type PathMap } from "./paths";
import type { BaseStore, LocalFileInfo, LocalStore } from "./sync/local";
import { ORDER_FILE } from "./sync/meta";

/**
 * Vault paths the plugin itself is writing right now. Vault events for these
 * come from sync, not from the person, so they mustn't trigger another sync
 * or be queued as renames.
 */
export class OwnWrites {
	private readonly paths = new Map<string, number>();

	/** Runs `fn` with `paths` marked as the plugin's own writes. */
	async around<T>(paths: string[], fn: () => Promise<T>): Promise<T> {
		for (const p of paths) this.paths.set(p, (this.paths.get(p) ?? 0) + 1);
		try {
			return await fn();
		} finally {
			// Vault events can arrive just after the write returns.
			window.setTimeout(() => {
				for (const p of paths) {
					const n = (this.paths.get(p) ?? 1) - 1;
					if (n <= 0) this.paths.delete(p);
					else this.paths.set(p, n);
				}
			}, 500);
		}
	}

	has(path: string): boolean {
		return this.paths.has(path);
	}
}

export class ObsidianLocalStore implements LocalStore {
	constructor(
		private readonly app: App,
		private readonly map: PathMap,
		private readonly own: OwnWrites,
	) {}

	private get vault() {
		return this.app.vault;
	}

	private fileAt(path: string): TFile | null {
		const f = this.vault.getAbstractFileByPath(normalizePath(this.map.toVault(path)));
		return f instanceof TFile ? f : null;
	}

	private folderAt(path: string): TFolder | null {
		const target = path === "" ? this.map.root : this.map.toVault(path);
		const f = target === "" ? this.vault.getRoot() : this.vault.getAbstractFileByPath(normalizePath(target));
		return f instanceof TFolder ? f : null;
	}

	private info(path: string, file: TFile): LocalFileInfo {
		return { path, mtime: file.stat.mtime, size: file.stat.size };
	}

	private filesWhere(test: (quirePath: string) => boolean): LocalFileInfo[] {
		const out: LocalFileInfo[] = [];
		for (const file of this.vault.getFiles()) {
			const q = this.map.toQuire(file.path);
			if (q !== null && test(q)) out.push(this.info(q, file));
		}
		return out;
	}

	async listPages(): Promise<LocalFileInfo[]> {
		return this.filesWhere(isSyncablePage);
	}

	async listAttachments(): Promise<LocalFileInfo[]> {
		return this.filesWhere(isAttachment);
	}

	async listSpaceFolders(): Promise<string[]> {
		const root = this.folderAt("");
		if (!root) return [];
		return root.children
			.filter((c): c is TFolder => c instanceof TFolder && isValidName(c.name) && c.name !== ATTACHMENTS_DIR)
			.map((c) => c.name);
	}

	async folderHasPages(folder: string): Promise<boolean> {
		const f = this.folderAt(folder);
		if (!f) return false;
		const walk = (node: TAbstractFile): boolean => {
			if (node instanceof TFile) {
				const q = this.map.toQuire(node.path);
				return q !== null && isSyncablePage(q);
			}
			return node instanceof TFolder && node.children.some(walk);
		};
		return walk(f);
	}

	/**
	 * Reads a page as it is on screen. An open editor saves typing only a
	 * couple of seconds after the last key, so its unsaved text is saved
	 * first. Otherwise sync could judge a page unchanged here, overwrite it
	 * with Quire's version and lose that typing; with it saved, the engine
	 * sees the page changed on both sides and merges instead.
	 */
	async readText(path: string): Promise<string | null> {
		const f = this.fileAt(path);
		if (!f) return null;
		await this.saveOpenEditors(f);
		return this.vault.read(f);
	}

	/** Saves unsaved changes in any open editor (Markdown or Quire's block editor) showing this file. */
	private async saveOpenEditors(file: TFile): Promise<void> {
		const views: TextFileView[] = [];
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (leaf.view instanceof TextFileView && leaf.view.file === file) views.push(leaf.view);
		});
		for (const view of views) await view.save();
	}

	async readBinary(path: string): Promise<ArrayBuffer | null> {
		const f = this.fileAt(path);
		return f ? this.vault.readBinary(f) : null;
	}

	async writeText(path: string, content: string): Promise<LocalFileInfo> {
		const vaultPath = normalizePath(this.map.toVault(path));
		return this.own.around([vaultPath], async () => {
			const existing = this.fileAt(path);
			if (existing) {
				await this.vault.modify(existing, content);
				return this.info(path, existing);
			}
			await this.ensureFolder(parentOf(path));
			return this.info(path, await this.vault.create(vaultPath, content));
		});
	}

	async writeBinary(path: string, data: ArrayBuffer): Promise<LocalFileInfo> {
		const vaultPath = normalizePath(this.map.toVault(path));
		return this.own.around([vaultPath], async () => {
			const existing = this.fileAt(path);
			if (existing) {
				await this.vault.modifyBinary(existing, data);
				return this.info(path, existing);
			}
			await this.ensureFolder(parentOf(path));
			return this.info(path, await this.vault.createBinary(vaultPath, data));
		});
	}

	async trash(path: string): Promise<void> {
		const vaultPath = normalizePath(this.map.toVault(path));
		const f = this.vault.getAbstractFileByPath(vaultPath);
		if (!f) return;
		// Respects the person's "Deleted files" setting (system or vault trash).
		await this.own.around([vaultPath], () => this.app.fileManager.trashFile(f));
	}

	async rename(from: string, to: string): Promise<void> {
		const f = this.fileAt(from);
		if (!f) return;
		const toVault = normalizePath(this.map.toVault(to));
		await this.ensureFolder(parentOf(to));
		// renameFile also updates links to the file across the vault.
		await this.own.around([f.path, toVault], () => this.app.fileManager.renameFile(f, toVault));
	}

	async ensureFolder(path: string): Promise<void> {
		if (path === "" && this.map.root === "") return;
		const target = normalizePath(path === "" ? this.map.root : this.map.toVault(path));
		const parts = target.split("/");
		for (let i = 1; i <= parts.length; i++) {
			const p = parts.slice(0, i).join("/");
			if (this.vault.getAbstractFileByPath(p)) continue;
			try {
				await this.own.around([p], () => this.vault.createFolder(p));
			} catch (err) {
				// Pages download in parallel; another may have just made this folder.
				if (!this.vault.getAbstractFileByPath(p)) throw err;
			}
		}
	}

	async removeFolderIfEmpty(path: string): Promise<void> {
		const f = this.folderAt(path);
		if (!f || f.children.length > 0) return;
		// Obsidian doesn't list hidden files, so check on disk: like Quire, a
		// folder holding only its page order still counts as empty.
		const listing = await this.vault.adapter.list(f.path);
		const hidden = listing.files.map((p) => p.slice(p.lastIndexOf("/") + 1));
		if (listing.folders.length > 0 || hidden.some((name) => name !== ORDER_FILE)) return;
		await this.own.around([f.path], () => this.vault.delete(f, true));
	}

	async readMetaFile(path: string): Promise<string | null> {
		const target = normalizePath(this.map.toVault(path));
		const adapter = this.vault.adapter;
		return (await adapter.exists(target)) ? adapter.read(target) : null;
	}

	async writeMetaFile(path: string, content: string | null): Promise<void> {
		const target = normalizePath(this.map.toVault(path));
		const adapter = this.vault.adapter;
		if (content === null) {
			if (await adapter.exists(target)) await adapter.remove(target);
			return;
		}
		await this.ensureFolder(parentOf(path));
		await adapter.write(target, content);
	}
}

/**
 * Keeps each synced version's text as a file in the plugin's folder, named
 * by its rev, so a later sync can do a three-way merge.
 */
export class AdapterBaseStore implements BaseStore {
	constructor(
		private readonly app: App,
		private readonly dir: string,
	) {}

	private pathFor(rev: string): string {
		return `${this.dir}/${rev}.md`;
	}

	async get(rev: string): Promise<string | null> {
		const p = this.pathFor(rev);
		return (await this.app.vault.adapter.exists(p)) ? this.app.vault.adapter.read(p) : null;
	}

	async put(rev: string, content: string): Promise<void> {
		const adapter = this.app.vault.adapter;
		if (!(await adapter.exists(this.dir))) await adapter.mkdir(this.dir);
		const p = this.pathFor(rev);
		if (!(await adapter.exists(p))) await adapter.write(p, content);
	}

	async retain(keep: Set<string>): Promise<void> {
		const adapter = this.app.vault.adapter;
		if (!(await adapter.exists(this.dir))) return;
		const listing = await adapter.list(this.dir);
		for (const file of listing.files) {
			const name = file.slice(file.lastIndexOf("/") + 1).replace(/\.md$/, "");
			if (!keep.has(name)) await adapter.remove(file);
		}
	}

	/** Removes every stored version (after the server or folder changes). */
	async clear(): Promise<void> {
		await this.retain(new Set());
	}
}
