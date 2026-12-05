// The sync engine: brings Obsidian and a Quire server to the same state.
//
// One run goes like this:
//   1. Fetch Quire's spaces and make sure every space exists on both sides.
//   2. Fetch Quire's page tree and replay renames made in Obsidian through
//      Quire's move API, so pages keep their history and Quire rewrites
//      links to them.
//   3. Re-create spaces deleted in Quire whose pages were edited here.
//   4. Hash the local pages and plan each page (planner.ts).
//   5. Carry out the plan: push, pull, merge, delete.
//   6. Sync the shared attachments/ folder.
//   7. Save what each side now has as the base for next time.
//
// A run that would delete a lot at once stops and asks first, since that
// looks more like a folder that went missing than a deliberate clean-up.

import { QuireClient, QuireError } from "../api/client";
import type { AttachmentInfo, Note, SecretWarning, Space, SpaceSection, Tree } from "../api/types";
import { ATTACHMENTS_DIR, isSyncablePage, isValidName, nameOf, parentOf, quireAttachmentName, spaceOf, stripMd } from "../paths";
import type { BaseStore, LocalFileInfo, LocalStore } from "./local";
import { mergeText } from "./merge";
import {
	ARRANGEMENT_KEY,
	canonicalArrangement,
	canonicalOrder,
	canonicalSpace,
	defaultColor,
	naturalCompare,
	ORDER_FILE,
	orderKey,
	planMeta,
	SECTIONS_FILE,
	SPACE_FILE,
	spaceKey,
	type Arrangement,
	type SpaceSettings,
} from "./meta";
import { planPages, type PageAction } from "./planner";
import { rev } from "./rev";
import { rekeyMoved, type SyncState } from "./state";

export interface SyncOptions {
	/** Also compare attachments even when nothing suggests they changed. */
	full?: boolean;
	/** Go ahead with a run that deletes many files at once. */
	allowLargeDelete?: boolean;
	/** Called as pages are processed, for a progress display. */
	onProgress?: (done: number, total: number) => void;
}

/** How many pages to download at once. */
const PULL_CONCURRENCY = 6;
/** Save progress after this many pages, so an interrupted sync picks up where it stopped. */
const SAVE_EVERY = 50;

export interface SyncReport {
	pushed: string[];
	pulled: string[];
	merged: string[];
	deletedRemote: string[];
	deletedLocal: string[];
	/** Pages restored instead of deleted, with the reason. */
	kept: { path: string; reason: string }[];
	newConflicts: string[];
	attachmentsUp: number;
	attachmentsDown: number;
	errors: { path: string; message: string }[];
	/**
	 * Pages in Quire's folder whose names Quire's own API refuses (a colon,
	 * say, from a file added straight to the server). They can't be fetched,
	 * so they're left out; renaming them in Quire's folder fixes it.
	 */
	unsyncable: string[];
	/** Pages Quire says look like they hold a password, key or token. */
	secrets: { path: string; warnings: SecretWarning[] }[];
	/**
	 * Settings (space order and headings, a space's colour, a folder's page
	 * order) changed both here and in Quire since the last sync, where
	 * Quire's version was kept. Described in words, for a notice.
	 */
	metaOverridden: string[];
}

/** Thrown when a run would delete more than looks safe; see SyncOptions.allowLargeDelete. */
export class LargeDeleteError extends Error {
	constructor(
		readonly remote: number,
		readonly local: number,
	) {
		super(`This sync would delete ${remote} page(s) in Quire and ${local} in Obsidian.`);
		this.name = "LargeDeleteError";
	}
}

/** True when deleting `count` of `known` files looks like an accident. */
export function isLargeDelete(count: number, known: number): boolean {
	return count > 50 || (count >= 10 && count > known / 5);
}

/** Conflict markers written by "Merge by hand" (see merge.ts). */
const CONFLICT_MARKERS = /^<<<<<<< Obsidian$[\s\S]*^>>>>>>> Quire$/m;
const CONFLICT_MARKERS_MESSAGE = "Still has conflict markers (<<<<<<< Obsidian … >>>>>>> Quire). Tidy them up and it will sync.";

export function hasConflictMarkers(content: string): boolean {
	return CONFLICT_MARKERS.test(content);
}

/** Marks an uploaded attachment whose time in Quire is filled in on the next listing. */
const UNKNOWN_MTIME = -1;

function emptyReport(): SyncReport {
	return {
		pushed: [],
		pulled: [],
		merged: [],
		deletedRemote: [],
		deletedLocal: [],
		kept: [],
		newConflicts: [],
		attachmentsUp: 0,
		attachmentsDown: 0,
		errors: [],
		unsyncable: [],
		secrets: [],
		metaOverridden: [],
	};
}

function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

export class SyncEngine {
	/** Each page's rev in Quire and here when the current run made its plan. */
	private remoteRevs = new Map<string, string>();
	private localRevs = new Map<string, string>();

	constructor(
		private readonly client: QuireClient,
		private readonly local: LocalStore,
		private readonly bases: BaseStore,
		/** The current state; the engine changes it in place. */
		private readonly state: SyncState,
		/** Saves the state; called after each run and after risky steps. */
		private readonly persist: () => Promise<void>,
	) {}

	async sync(options: SyncOptions = {}): Promise<SyncReport> {
		const report = emptyReport();

		// Spaces first: a page moved into a space made here since the last sync
		// can only be moved in Quire once that space exists there.
		let spaces = await this.syncSpaces(await this.client.spaces(), report);

		let tree = await this.client.tree();
		if (this.state.moves.length > 0) {
			if (await this.replayMoves(tree, report)) tree = await this.client.tree();
			await this.persist();
		}

		const remote = new Map<string, string>();
		for (const n of tree.notes) {
			if (isSyncablePage(n.path)) remote.set(n.path, n.rev);
			else report.unsyncable.push(n.path);
		}
		const local = await this.hashLocalPages();
		this.remoteRevs = remote;
		this.localRevs = local;
		spaces = await this.recreateEditedSpaces(spaces, local, report);
		const actions = planPages({
			base: this.state.pages,
			local,
			remote,
			skip: new Set(Object.keys(this.state.conflicts)),
		});

		this.checkDeleteSize(actions, options);

		const remoteChanged = actions.some((a) => a.kind === "pull" || a.kind === "merge" || a.kind === "deleteLocal");
		await this.applyAll(actions, report, options);

		await this.deleteRemovedSpaces(spaces, report);
		await this.removeSpacesDeletedInQuire(spaces, report);

		// Pages changed: fetch the tree again so settings see the pages as they are now.
		const pagesChanged = remoteChanged || report.pushed.length > 0 || report.merged.length > 0 || report.deletedRemote.length > 0;
		let current = pagesChanged ? await this.client.tree() : tree;
		({ spaces, tree: current } = await this.syncMeta(spaces, current, report, !!options.full));

		const attachmentsChanged = options.full || remoteChanged || this.state.lastSync === 0 || (await this.localAttachmentsChanged());
		if (attachmentsChanged) {
			try {
				await this.syncAttachments(report, options);
			} catch (err) {
				if (err instanceof LargeDeleteError) throw err;
				report.errors.push({ path: ATTACHMENTS_DIR, message: errorMessage(err) });
			}
		}

		await this.refreshMeta(current, spaces);
		this.state.lastSync = Date.now();
		await this.bases.retain(this.revsToKeep());
		await this.persist();
		return report;
	}

	// --- Renames ----------------------------------------------------------------

	/**
	 * Sends renames made in Obsidian to Quire. A move of a page also moves its
	 * sub-pages there, so later queued moves that are already covered are
	 * dropped. A move Quire refuses is dropped too; the planner then sees it
	 * as a delete plus a create, which loses only the page's history.
	 */
	private async replayMoves(tree: Tree, report: SyncReport): Promise<boolean> {
		const remotePaths = new Set(tree.notes.map((n) => n.path));
		const remoteFolders = new Set(tree.folders);
		const done: { fromBase: string; toBase: string }[] = [];
		let moved = false;

		const covered = (fromBase: string, toBase: string) =>
			done.some(
				(d) =>
					(fromBase === d.fromBase || fromBase.startsWith(d.fromBase + "/")) &&
					toBase === d.toBase + fromBase.slice(d.fromBase.length),
			);

		for (const move of this.state.moves) {
			const fromBase = stripMd(move.from);
			const toBase = stripMd(move.to);
			if (fromBase === toBase || covered(fromBase, toBase)) continue;
			// Quire only needs to hear about pages it has.
			const known = remotePaths.has(fromBase + ".md") || remoteFolders.has(fromBase);
			if (!known || !fromBase.includes("/") || !toBase.includes("/")) continue;
			try {
				await this.client.move(fromBase, toBase);
				rekeyMoved(this.state, fromBase, toBase);
				done.push({ fromBase, toBase });
				moved = true;
			} catch (err) {
				report.errors.push({ path: move.from, message: `Couldn't rename in Quire (${errorMessage(err)}); it will be re-created instead.` });
			}
		}
		this.state.moves = [];
		return moved;
	}

	// --- Spaces -----------------------------------------------------------------

	/**
	 * Creates in Quire the spaces made as folders here, and the folders for
	 * spaces made in Quire. Returns Quire's spaces afterwards.
	 */
	private async syncSpaces(remoteSpaces: Space[], report: SyncReport): Promise<Space[]> {
		const remoteNames = new Set(remoteSpaces.map((s) => s.name));
		const localNames = new Set(await this.local.listSpaceFolders());
		const known = new Set(this.state.spaces);
		let created = false;

		for (const name of localNames) {
			if (remoteNames.has(name) || known.has(name) || !isValidName(name)) continue;
			try {
				await this.client.createSpace(name);
				created = true;
			} catch (err) {
				report.errors.push({ path: name, message: `Couldn't create the space in Quire: ${errorMessage(err)}` });
			}
		}
		for (const name of remoteNames) {
			// A space deleted here since the last sync is handled in deleteRemovedSpaces.
			if (!localNames.has(name) && !known.has(name)) await this.local.ensureFolder(name);
		}
		return created ? this.client.spaces() : remoteSpaces;
	}

	/**
	 * Deletes from Quire a space whose folder was deleted here, once its pages
	 * are gone. A space with pages edited in Quire meanwhile stays, and its
	 * folder comes back.
	 */
	private async deleteRemovedSpaces(spaces: Space[], report: SyncReport): Promise<void> {
		const localNames = new Set(await this.local.listSpaceFolders());
		for (const space of spaces) {
			if (localNames.has(space.name)) continue;
			if (!this.state.spaces.includes(space.name)) continue;
			const remaining = Object.keys(this.state.pages).filter((p) => spaceOf(p) === space.name);
			if (remaining.length > 0) {
				await this.local.ensureFolder(space.name);
				continue;
			}
			try {
				await this.client.deleteSpace(space.name);
			} catch (err) {
				report.errors.push({ path: space.name, message: `Couldn't delete the space in Quire: ${errorMessage(err)}` });
			}
		}
	}

	/** Spaces that were on both sides last time, are still here, but are gone from Quire. */
	private async spacesDeletedInQuire(spaces: Space[]): Promise<string[]> {
		const remoteNames = new Set(spaces.map((s) => s.name));
		const localNames = await this.local.listSpaceFolders();
		return localNames.filter((n) => this.state.spaces.includes(n) && !remoteNames.has(n));
	}

	/**
	 * A space deleted in Quire whose pages were edited or added here comes
	 * back, so those edits have somewhere to go (edits win over deletes).
	 */
	private async recreateEditedSpaces(spaces: Space[], local: Map<string, string>, report: SyncReport): Promise<Space[]> {
		let created = false;
		for (const name of await this.spacesDeletedInQuire(spaces)) {
			const edited = [...local].some(([path, r]) => spaceOf(path) === name && this.state.pages[path] !== r);
			if (!edited) continue;
			try {
				await this.client.createSpace(name);
				created = true;
				report.kept.push({ path: name, reason: "The space was deleted in Quire, but pages in it were changed here, so it was made again." });
			} catch (err) {
				report.errors.push({ path: name, message: `Couldn't re-create the space in Quire: ${errorMessage(err)}` });
			}
		}
		return created ? this.client.spaces() : spaces;
	}

	/**
	 * Once the pages of a space deleted in Quire are gone here too, moves its
	 * folder to the trash, so it isn't sent back to Quire as a new space.
	 */
	private async removeSpacesDeletedInQuire(spaces: Space[], report: SyncReport): Promise<void> {
		for (const name of await this.spacesDeletedInQuire(spaces)) {
			try {
				if (!(await this.local.folderHasPages(name))) await this.local.trash(name);
			} catch (err) {
				report.errors.push({ path: name, message: `Couldn't remove the folder of a space deleted in Quire: ${errorMessage(err)}` });
			}
		}
	}

	// --- Pages ------------------------------------------------------------------

	/** Hashes every local page, reusing remembered hashes for unchanged files. */
	private async hashLocalPages(): Promise<Map<string, string>> {
		const files = await this.local.listPages();
		const out = new Map<string, string>();
		const seen = new Set<string>();
		for (const file of files) {
			seen.add(file.path);
			const cached = this.state.localHashes[file.path];
			if (cached && cached.mtime === file.mtime && cached.size === file.size) {
				out.set(file.path, cached.rev);
				continue;
			}
			const content = await this.local.readText(file.path);
			if (content === null) continue;
			const r = await rev(content);
			this.state.localHashes[file.path] = { mtime: file.mtime, size: file.size, rev: r };
			out.set(file.path, r);
		}
		for (const path of Object.keys(this.state.localHashes)) {
			if (!seen.has(path)) delete this.state.localHashes[path];
		}
		return out;
	}

	private checkDeleteSize(actions: PageAction[], options: SyncOptions): void {
		if (options.allowLargeDelete) return;
		const known = Object.keys(this.state.pages).length;
		const remote = actions.filter((a) => a.kind === "deleteRemote").length;
		const local = actions.filter((a) => a.kind === "deleteLocal").length;
		if (isLargeDelete(remote, known) || isLargeDelete(local, known)) throw new LargeDeleteError(remote, local);
	}

	/**
	 * Carries out the plan. Downloads are independent of each other, so they
	 * run a few at a time after the rest, which run in order. Progress is
	 * reported and saved as it goes.
	 */
	private async applyAll(actions: PageAction[], report: SyncReport, options: SyncOptions): Promise<void> {
		const pulls = actions.filter((a) => a.kind === "pull");
		const others = actions.filter((a) => a.kind !== "pull");
		let done = 0;
		const run = async (action: PageAction) => {
			try {
				await this.apply(action, report);
			} catch (err) {
				report.errors.push({ path: action.path, message: errorMessage(err) });
			}
			done++;
			options.onProgress?.(done, actions.length);
			if (done % SAVE_EVERY === 0) await this.persist();
		};

		for (const action of others) await run(action);
		let next = 0;
		const worker = async () => {
			while (next < pulls.length) await run(pulls[next++]);
		};
		await Promise.all(Array.from({ length: Math.min(PULL_CONCURRENCY, pulls.length) }, worker));
	}

	private async apply(action: PageAction, report: SyncReport): Promise<void> {
		switch (action.kind) {
			case "adopt": {
				const content = await this.local.readText(action.path);
				if (content !== null) await this.bases.put(action.rev, content);
				this.state.pages[action.path] = action.rev;
				return;
			}
			case "forget":
				delete this.state.pages[action.path];
				return;
			case "pull":
				return this.pull(action.path, report);
			case "push":
				return this.push(action.path, action.baseRev, report);
			case "merge":
				return this.merge(action.path, action.baseRev, report);
			case "deleteRemote":
				return this.deleteRemote(action.path, report);
			case "deleteLocal":
				return this.deleteLocal(action.path, report);
		}
	}

	/** Records a version both sides now have. */
	private async settle(path: string, content: string, info?: LocalFileInfo): Promise<void> {
		const r = await rev(content);
		await this.bases.put(r, content);
		this.state.pages[path] = r;
		if (info) this.state.localHashes[path] = { mtime: info.mtime, size: info.size, rev: r };
	}

	/**
	 * Whether the local file still matches what the plan saw. Someone may be
	 * typing in it while a sync runs; if so, the write is skipped and the
	 * next sync merges instead of overwriting.
	 */
	private async unchangedSincePlan(path: string, expected = this.localRevs.get(path)): Promise<boolean> {
		const current = await this.local.readText(path);
		const now = current === null ? undefined : await rev(current);
		return now === expected;
	}

	private async pull(path: string, report: SyncReport): Promise<void> {
		let note;
		try {
			note = await this.client.note(path);
		} catch (err) {
			// Gone since the tree was fetched (moved or trashed along with its parent).
			if (err instanceof QuireError && err.status === 404) return;
			throw err;
		}
		if (note.virtual) return;
		if (!(await this.unchangedSincePlan(path))) return;
		const info = await this.local.writeText(path, note.content);
		await this.settle(path, note.content, info);
		report.pulled.push(path);
	}

	private async push(path: string, baseRev: string, report: SyncReport): Promise<void> {
		const content = await this.local.readText(path);
		if (content === null) return;
		if (hasConflictMarkers(content)) {
			report.errors.push({ path, message: CONFLICT_MARKERS_MESSAGE });
			return;
		}
		try {
			this.noteSecrets(await this.client.saveNote(path, content, baseRev), report);
		} catch (err) {
			if (!(err instanceof QuireError) || err.status !== 409) throw err;
			if (err.body.missing) {
				// Deleted or moved in Quire meanwhile: put this edit back as a new page.
				await this.client.saveNote(path, content, "");
			} else {
				// Changed in Quire since the tree was fetched: merge with that.
				return this.merge(path, baseRev, report);
			}
		}
		await this.settle(path, content);
		report.pushed.push(path);
	}

	/** Passes on Quire's warning about what looks like a secret on a saved page. */
	private noteSecrets(note: Note, report: SyncReport): void {
		if (note?.warnings?.length) report.secrets.push({ path: note.path, warnings: note.warnings });
	}

	private async merge(path: string, baseRev: string, report: SyncReport): Promise<void> {
		const [local, remote] = await Promise.all([this.local.readText(path), this.client.note(path)]);
		if (local === null) return this.pull(path, report);
		if (hasConflictMarkers(local)) {
			report.errors.push({ path, message: CONFLICT_MARKERS_MESSAGE });
			return;
		}
		const base = baseRev === "" ? "" : await this.bases.get(baseRev);

		const result = base === null ? null : mergeText(base, local, remote.content);
		if (!result || result.conflict) {
			this.state.conflicts[path] = { path, remoteRev: remote.rev, remoteContent: remote.content, baseRev, at: Date.now() };
			report.newConflicts.push(path);
			return;
		}
		// Typed into since it was read: leave it for the next sync to merge.
		const localRev = await rev(local);
		if (!(await this.unchangedSincePlan(path, localRev))) return;
		this.noteSecrets(await this.client.saveNote(path, result.text, remote.rev), report);
		if (!(await this.unchangedSincePlan(path, localRev))) return;
		const info = result.text === local ? undefined : await this.local.writeText(path, result.text);
		await this.settle(path, result.text, info);
		report.merged.push(path);
	}

	private async deleteRemote(path: string, report: SyncReport): Promise<void> {
		// Deleting a page in Quire also deletes its sub-pages. If they're
		// still here, bring the page back rather than lose them.
		if (await this.local.folderHasPages(stripMd(path))) {
			await this.pull(path, report);
			report.kept.push({ path, reason: "It has sub-pages, and deleting it in Quire would delete them too." });
			return;
		}
		// Quire's sub-pages go with it too: keep it if any were added or
		// edited in Quire since the last sync, since edits win over deletes.
		const prefix = stripMd(path) + "/";
		const changedInQuire = [...this.remoteRevs].some(([p, r]) => p.startsWith(prefix) && this.state.pages[p] !== r);
		if (changedInQuire) {
			await this.pull(path, report);
			report.kept.push({ path, reason: "Its sub-pages were changed in Quire, and deleting it there would delete them too." });
			return;
		}
		try {
			await this.client.deleteNote(path);
		} catch (err) {
			if (!(err instanceof QuireError && err.status === 404)) throw err;
		}
		delete this.state.pages[path];
		report.deletedRemote.push(path);
	}

	private async deleteLocal(path: string, report: SyncReport): Promise<void> {
		await this.local.trash(path);
		delete this.state.pages[path];
		delete this.state.localHashes[path];
		report.deletedLocal.push(path);
		// Like Quire, don't leave an empty sub-page folder behind.
		const folder = parentOf(path);
		if (folder.includes("/")) await this.local.removeFolderIfEmpty(folder);
	}

	// --- Conflicts --------------------------------------------------------------

	/** Settles a conflict by keeping this device's version. */
	async keepLocal(path: string): Promise<void> {
		const conflict = this.state.conflicts[path];
		if (!conflict) return;
		const content = await this.local.readText(path);
		if (content === null) return;
		await this.client.saveNote(path, content, "", true);
		await this.settle(path, content);
		delete this.state.conflicts[path];
		await this.persist();
	}

	/** Settles a conflict by taking Quire's version. */
	async keepRemote(path: string): Promise<void> {
		const conflict = this.state.conflicts[path];
		if (!conflict) return;
		const note = await this.client.note(path);
		const info = await this.local.writeText(path, note.content);
		await this.settle(path, note.content, info);
		delete this.state.conflicts[path];
		await this.persist();
	}

	/**
	 * Writes both versions into the page with conflict markers. The page then
	 * counts as edited here on top of Quire's version, so once it's tidied
	 * up, the next sync sends the result.
	 */
	async markConflict(path: string): Promise<void> {
		const conflict = this.state.conflicts[path];
		if (!conflict) return;
		const local = (await this.local.readText(path)) ?? "";
		const base = conflict.baseRev ? ((await this.bases.get(conflict.baseRev)) ?? "") : "";
		const merged = mergeText(base, local, conflict.remoteContent);
		await this.bases.put(conflict.remoteRev, conflict.remoteContent);
		this.state.pages[path] = conflict.remoteRev;
		await this.local.writeText(path, merged.text);
		delete this.state.conflicts[path];
		await this.persist();
	}

	// --- Quire's settings ---------------------------------------------------------

	/**
	 * Syncs Quire's settings (the spaces' order and headings, each space's
	 * description, colour and icon, each folder's page order) between Quire
	 * and the vault's copies of its settings files, setting by setting; see
	 * meta.ts. Only spaces and pages on both sides are compared, so a space
	 * or page still on its way doesn't count as a change. Returns Quire's
	 * spaces and tree, fetched again when something was sent.
	 */
	private async syncMeta(spaces: Space[], tree: Tree, report: SyncReport, full: boolean): Promise<{ spaces: Space[]; tree: Tree }> {
		const localSpaceNames = new Set(await this.local.listSpaceFolders());
		const shared = new Set(spaces.map((s) => s.name).filter((n) => localSpaceNames.has(n)));
		const local = new Map<string, string | undefined>();
		const remote = new Map<string, string | undefined>();
		const keys = new Set(Object.keys(this.state.metaBase));
		/** The pages on both sides in each folder whose order is compared. */
		const sharedChildren = new Map<string, Set<string>>();

		// The spaces' order and headings. Quire servers from before headings
		// existed refuse to list them; then this is left alone.
		let sections: SpaceSection[] | null = null;
		try {
			sections = await this.client.sections();
		} catch {
			sections = null;
		}
		if (sections) {
			keys.add(ARRANGEMENT_KEY);
			remote.set(ARRANGEMENT_KEY, canonicalArrangement(spaces.map((s) => s.name), sections, shared));
			local.set(ARRANGEMENT_KEY, canonicalArrangement(await this.readMetaJson(ORDER_FILE), await this.readMetaJson(SECTIONS_FILE), shared));
		} else {
			keys.delete(ARRANGEMENT_KEY);
		}

		// Each space's description, colour and icon.
		for (const space of spaces) {
			if (!shared.has(space.name)) continue;
			const key = spaceKey(space.name);
			keys.add(key);
			remote.set(key, canonicalSpace(space.name, space));
			local.set(key, canonicalSpace(space.name, await this.readMetaJson(`${space.name}/${SPACE_FILE}`)));
		}

		// Each folder's page order: folders Quire has an order for, ones synced
		// before, ones reordered here since, and on a full sync every folder here.
		const remoteKids = childrenByFolder(
			tree.notes.map((n) => n.path).filter(isSyncablePage),
			tree.folders,
		);
		const localKids = childrenByFolder((await this.local.listPages()).map((f) => f.path), []);
		const folders = new Set<string>(Object.keys(tree.order ?? {}));
		for (const key of [...keys, ...this.state.metaDirty]) if (key.startsWith("order:")) folders.add(key.slice("order:".length));
		if (full) for (const folder of localKids.keys()) folders.add(folder);
		for (const folder of folders) {
			// Only folders in a space both sides have.
			if (!shared.has(spaceOf(folder))) continue;
			const both = new Set([...(remoteKids.get(folder) ?? [])].filter((n) => localKids.get(folder)?.has(n)));
			const key = orderKey(folder);
			keys.add(key);
			sharedChildren.set(folder, both);
			remote.set(key, canonicalOrder(tree.order?.[folder] ?? [], both));
			local.set(key, both.size ? canonicalOrder(await this.readMetaJson(`${folder}/${ORDER_FILE}`), both) : undefined);
		}

		let sent = false;
		const failed: string[] = [];
		for (const action of planMeta(this.state.metaBase, local, remote, keys)) {
			try {
				if (action.kind === "push") {
					await this.pushMeta(action.key, action.value, shared, sharedChildren);
					sent = true;
				} else if (action.kind === "pull") {
					await this.pullMeta(action.key, action.value);
					if (action.overrode) report.metaOverridden.push(describeMetaKey(action.key));
				}
				if (action.value === undefined) delete this.state.metaBase[action.key];
				else this.state.metaBase[action.key] = action.value;
			} catch (err) {
				failed.push(action.key);
				report.errors.push({ path: describeMetaKey(action.key), message: errorMessage(err) });
			}
		}
		// Keep what couldn't be sent, so the next sync tries again.
		this.state.metaDirty = failed.filter((k) => k.startsWith("order:"));
		if (!sent) return { spaces, tree };
		return { spaces: await this.client.spaces(), tree: await this.client.tree() };
	}

	/** Reads one of the vault's Quire settings files as JSON; null when missing or unreadable, as Quire treats it. */
	private async readMetaJson(path: string): Promise<unknown> {
		const text = await this.local.readMetaFile(path);
		if (text === null) return null;
		try {
			return JSON.parse(text);
		} catch {
			return null;
		}
	}

	/** Sends one setting to Quire. Undefined means Quire's default. */
	private async pushMeta(key: string, value: string | undefined, shared: Set<string>, children: Map<string, Set<string>>): Promise<void> {
		if (key === ARRANGEMENT_KEY) {
			const arrangement: Arrangement = value ? JSON.parse(value) : { order: [...shared].sort(naturalCompare), sections: [] };
			await this.client.arrangeSpaces([...arrangement.order, ...arrangement.sections.flatMap((s) => s.spaces)], arrangement.sections);
		} else if (key.startsWith("space:")) {
			const name = key.slice("space:".length);
			const settings: SpaceSettings = value ? JSON.parse(value) : { description: "", color: defaultColor(name), icon: "" };
			await this.client.updateSpace(name, settings);
		} else if (key.startsWith("order:")) {
			// Quire places one page at a time, so put each at the end in turn.
			const folder = key.slice("order:".length);
			const names: string[] = value ? JSON.parse(value) : [...(children.get(folder) ?? [])].sort(naturalCompare);
			for (const name of names) await this.client.reorder(`${folder}/${name}.md`, folder, "");
		}
	}

	/** Writes one of Quire's settings into the vault's copy of its files. Undefined means Quire's default. */
	private async pullMeta(key: string, value: string | undefined): Promise<void> {
		const json = (data: unknown) => JSON.stringify(data, null, 2) + "\n";
		if (key === ARRANGEMENT_KEY) {
			const arrangement: Arrangement | null = value ? JSON.parse(value) : null;
			// As Quire writes them: the order lists every space as the menu shows them.
			await this.local.writeMetaFile(ORDER_FILE, arrangement ? json([...arrangement.order, ...arrangement.sections.flatMap((s) => s.spaces)]) : null);
			await this.local.writeMetaFile(SECTIONS_FILE, arrangement?.sections.length ? json(arrangement.sections) : null);
		} else if (key.startsWith("space:")) {
			const name = key.slice("space:".length);
			const settings: SpaceSettings | null = value ? JSON.parse(value) : null;
			const file = settings && { description: settings.description, color: settings.color, ...(settings.icon ? { icon: settings.icon } : {}) };
			await this.local.writeMetaFile(`${name}/${SPACE_FILE}`, file ? json(file) : null);
		} else if (key.startsWith("order:")) {
			const folder = key.slice("order:".length);
			await this.local.writeMetaFile(`${folder}/${ORDER_FILE}`, value ? json(JSON.parse(value)) : null);
		}
	}

	// --- Attachments ------------------------------------------------------------

	private async localAttachmentsChanged(): Promise<boolean> {
		const files = await this.local.listAttachments();
		const base = this.state.attachments;
		if (files.length !== Object.keys(base).length) return true;
		return files.some((f) => base[f.path]?.localMtime !== f.mtime);
	}

	/**
	 * Attachments are treated as write-once, as Quire does: new files are
	 * copied each way and deletions are passed on. Quire keeps a file that a
	 * page still uses even when asked to delete it, so it then comes back.
	 */
	private async syncAttachments(report: SyncReport, options: SyncOptions): Promise<void> {
		const remoteList = await this.client.attachments();
		const remote = new Map<string, AttachmentInfo>(remoteList.map((a) => [a.path, a]));
		const local = new Map((await this.local.listAttachments()).map((f) => [f.path, f]));
		const base = this.state.attachments;

		const toTrashRemote: string[] = [];
		const toTrashLocal: string[] = [];
		const all = new Set([...Object.keys(base), ...remote.keys(), ...local.keys()]);

		for (const path of all) {
			const b = base[path];
			const l = local.get(path);
			const r = remote.get(path);
			try {
				if (!b) {
					if (l && r) {
						if (l.size === r.size) base[path] = { size: r.size, remoteMtime: r.mtime, localMtime: l.mtime };
						else {
							// Two different files with one name: keep both.
							await this.uploadAttachment(l, report);
							await this.downloadAttachment(r, report);
						}
					} else if (l) await this.uploadAttachment(l, report);
					else if (r) await this.downloadAttachment(r, report);
					continue;
				}
				// Just uploaded: Quire's time for it wasn't known until this listing.
				if (r && b.remoteMtime === UNKNOWN_MTIME) b.remoteMtime = r.mtime;
				if (!l && !r) delete base[path];
				else if (!l && r) {
					if (r.mtime === b.remoteMtime) toTrashRemote.push(path);
					else await this.downloadAttachment(r, report);
				} else if (l && !r) {
					if (l.mtime === b.localMtime) toTrashLocal.push(path);
					else await this.uploadAttachment(l, report);
				} else if (l && r && r.mtime !== b.remoteMtime && l.mtime === b.localMtime) {
					await this.downloadAttachment(r, report);
				}
			} catch (err) {
				report.errors.push({ path, message: errorMessage(err) });
			}
		}

		const known = Object.keys(base).length;
		if (!options.allowLargeDelete && (isLargeDelete(toTrashRemote.length, known) || isLargeDelete(toTrashLocal.length, known))) {
			throw new LargeDeleteError(toTrashRemote.length, toTrashLocal.length);
		}
		if (toTrashRemote.length > 0) {
			await this.client.trashAttachments(toTrashRemote);
			for (const path of toTrashRemote) delete base[path];
		}
		for (const path of toTrashLocal) {
			await this.local.trash(path);
			delete base[path];
		}
	}

	private async downloadAttachment(r: AttachmentInfo, report: SyncReport): Promise<void> {
		const data = await this.client.download(r.path);
		const info = await this.local.writeBinary(r.path, data);
		this.state.attachments[r.path] = { size: r.size, remoteMtime: r.mtime, localMtime: info.mtime };
		report.attachmentsDown++;
	}

	/**
	 * Uploads a local attachment. Quire names uploads itself (no spaces, and a
	 * number when the name is taken), so the local file is renamed to match,
	 * which also updates the links to it.
	 */
	private async uploadAttachment(file: LocalFileInfo, report: SyncReport): Promise<void> {
		const data = await this.local.readBinary(file.path);
		if (!data) return;
		const uploaded = await this.client.upload(quireAttachmentName(nameOf(file.path)), data);
		let mtime = file.mtime;
		if (uploaded.path !== file.path) {
			await this.local.rename(file.path, uploaded.path);
			const renamed = (await this.local.listAttachments()).find((f) => f.path === uploaded.path);
			mtime = renamed?.mtime ?? mtime;
		}
		this.state.attachments[uploaded.path] = { size: data.byteLength, remoteMtime: UNKNOWN_MTIME, localMtime: mtime };
		report.attachmentsUp++;
	}

	// --- Bookkeeping -------------------------------------------------------------

	private async refreshMeta(tree: Tree, spaces: Space[]): Promise<void> {
		let sections = this.state.meta.sections;
		try {
			sections = await this.client.sections();
		} catch {
			// Older Quire servers have no sections; keep what we had.
		}
		this.state.meta = {
			spaces,
			sections,
			order: tree.order ?? {},
			databases: tree.notes.filter((n) => n.kind === "database").map((n) => n.path),
		};
		this.state.spaces = spaces.map((s) => s.name);
	}

	private revsToKeep(): Set<string> {
		const keep = new Set(Object.values(this.state.pages));
		for (const c of Object.values(this.state.conflicts)) if (c.baseRev) keep.add(c.baseRev);
		return keep;
	}
}

/**
 * The names of the pages in each folder (a page's file name without .md,
 * or its sub-page folder's name), from a list of page paths and folders,
 * as Quire counts them when keeping a folder's order.
 */
function childrenByFolder(pages: string[], folders: string[]): Map<string, Set<string>> {
	const out = new Map<string, Set<string>>();
	const add = (folder: string, name: string) => {
		if (!folder) return;
		let names = out.get(folder);
		if (!names) out.set(folder, (names = new Set()));
		names.add(name);
	};
	for (const page of pages) {
		add(parentOf(page), nameOf(stripMd(page)));
		// Each folder on the way is a page too (one with sub-pages).
		for (let folder = parentOf(page); folder.includes("/"); folder = parentOf(folder)) add(parentOf(folder), nameOf(folder));
	}
	for (const folder of folders) add(parentOf(folder), nameOf(folder));
	return out;
}

/** A setting's key in words, for messages. */
function describeMetaKey(key: string): string {
	if (key === ARRANGEMENT_KEY) return "Space order and headings";
	if (key.startsWith("space:")) return `Settings of the space "${key.slice("space:".length)}"`;
	if (key.startsWith("order:")) return `Page order in "${key.slice("order:".length)}"`;
	return key;
}
