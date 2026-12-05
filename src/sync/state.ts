// What the sync engine remembers between runs, saved in the plugin's folder.

import type { Space, SpaceSection } from "../api/types";

/** A pending rename or move made in Obsidian, in Quire paths. */
export interface PendingMove {
	from: string;
	to: string;
}

/** A page both sides changed in ways that couldn't be merged automatically. */
export interface Conflict {
	path: string;
	/** Quire's version at the time of the conflict. */
	remoteRev: string;
	remoteContent: string;
	/** The common ancestor's rev, "" when both sides created the page. */
	baseRev: string;
	/** Unix milliseconds. */
	at: number;
}

export interface AttachmentBase {
	size: number;
	/** Quire's modification time, Unix milliseconds. */
	remoteMtime: number;
	/** The local file's modification time when last synced. */
	localMtime: number;
}

/** Remembered hash of a local file, so unchanged files aren't re-read. */
export interface LocalHash {
	mtime: number;
	size: number;
	rev: string;
}

/** Quire metadata the sidebar shows, cached so it works offline. */
export interface QuireMeta {
	spaces: Space[];
	sections: SpaceSection[];
	/** Each folder's custom page order. */
	order: Record<string, string[]>;
	/** Pages that are databases. */
	databases: string[];
}

export interface SyncState {
	/** Each page's rev at the end of the last sync. */
	pages: Record<string, string>;
	attachments: Record<string, AttachmentBase>;
	/** Spaces that existed on both sides at the end of the last sync. */
	spaces: string[];
	localHashes: Record<string, LocalHash>;
	moves: PendingMove[];
	conflicts: Record<string, Conflict>;
	meta: QuireMeta;
	/**
	 * Each Quire setting (space order and headings, a space's colour and
	 * icon, a folder's page order) as both sides had it at the last sync,
	 * keyed as in sync/meta.ts. Missing means Quire's default.
	 */
	metaBase: Record<string, string>;
	/** Settings changed on this device since the last sync that sync wouldn't otherwise look at (folders' page order). */
	metaDirty: string[];
	/** Unix milliseconds of the last finished sync, 0 if never. */
	lastSync: number;
	/** The server and folder this state belongs to; a change starts afresh. */
	server: string;
	root: string;
}

export function emptyState(server = "", root = ""): SyncState {
	return {
		pages: {},
		attachments: {},
		spaces: [],
		localHashes: {},
		moves: [],
		conflicts: {},
		meta: { spaces: [], sections: [], order: {}, databases: [] },
		metaBase: {},
		metaDirty: [],
		lastSync: 0,
		server,
		root,
	};
}

/** Fills in fields missing from an older or partial saved state. */
export function loadState(saved: Partial<SyncState> | null | undefined): SyncState {
	const fresh = emptyState();
	if (!saved) return fresh;
	return { ...fresh, ...saved, meta: { ...fresh.meta, ...(saved.meta ?? {}) } };
}

/**
 * Re-keys every entry for a moved page (and its sub-pages) from one base
 * path to another, so a rename isn't seen as a delete and a create.
 */
export function rekeyMoved(state: SyncState, fromBase: string, toBase: string): void {
	const move = (path: string): string | null => {
		if (path === fromBase + ".md") return toBase + ".md";
		if (path.startsWith(fromBase + "/")) return toBase + path.slice(fromBase.length);
		return null;
	};
	for (const record of [state.pages, state.localHashes, state.conflicts] as Record<string, unknown>[]) {
		for (const key of Object.keys(record)) {
			const next = move(key);
			if (next === null) continue;
			record[next] = record[key];
			delete record[key];
			const value = record[next] as { path?: string };
			if (value && typeof value === "object" && "path" in value) value.path = next;
		}
	}
}
