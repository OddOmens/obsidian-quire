// Where Quire's metadata and server-side features come from.
//
// With a server, spaces' colours and order, the calendar and so on come from
// Quire's API. Without one ("local only"), the plugin reads and writes the
// same files Quire keeps in its notes folder:
//
//   .order.json            the order of the spaces (["Work", "Home"])
//   .sections.json         section headings and their spaces
//   Space/.space.json      a space's description, colour and icon
//   Space/.order.json      the order of a folder's pages
//
// (A database's rows and columns, Page.csv and Page.schema.json, are read
// and written by local-tables.ts.)
//
// so a local vault keeps working the Quire way, and stays a valid Quire
// notes folder that a Quire server could use as-is later.

import { normalizePath, TFile, TFolder, type App } from "obsidian";
import { UnreachableError } from "./api/client";
import type { CalendarEvent, Space, SpaceSection } from "./api/types";
import type QuirePlugin from "./main";
import { ATTACHMENTS_DIR, isSyncablePage, isValidName, parentOf, titleOf } from "./paths";
import { defaultColor, naturalCompare, ORDER_FILE, orderKey, SECTIONS_FILE, SPACE_FILE } from "./sync/meta";
import type { QuireMeta } from "./sync/state";

// Quire's colour rules live with the settings sync; re-exported for the views.
export { defaultColor, SPACE_COLOURS } from "./sync/meta";

/** What the plugin needs that differs between having a server and not. */
export interface Backend {
	/** True when changes go to a Quire server. */
	readonly remote: boolean;
	/** Reloads spaces, headings, page order and databases into plugin.state.meta. */
	refreshMeta(): Promise<void>;
	updateSpace(name: string, changes: { description?: string; color?: string; icon?: string }): Promise<void>;
	arrangeSpaces(names: string[], sections: SpaceSection[]): Promise<void>;
	/** Places a page before a sibling (or last) in its folder's order. */
	reorderPage(base: string, beforeBase: string): Promise<void>;
	calendar(from: string, to: string): Promise<{ events: CalendarEvent[]; note?: string }>;
}

// --- Helpers shared with Quire's own rules --------------------------------------

const HEX_COLOUR = /^#[0-9a-fA-F]{6}$/;

const DATED = /(^|[\s(])@(\d{4}-\d{2}-\d{2})\b/;
const TASK = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s?/;
const LIST = /^\s*(?:[-*+]|\d+[.)])\s+/;

/**
 * Dated lines of a page between two dates (YYYY-MM-DD, both included), as
 * Quire's calendar lists them: to-dos as tasks, other lines as dates, with
 * the date chip taken out of the title.
 */
export function datedLines(path: string, pageTitle: string, text: string, from: string, to: string): CalendarEvent[] {
	const out: CalendarEvent[] = [];
	let inCode = false;
	text.split("\n").forEach((line, i) => {
		if (/^\s*(```|~~~)/.test(line)) inCode = !inCode;
		if (inCode) return;
		const m = DATED.exec(line);
		if (!m || m[2] < from || m[2] > to) return;
		const task = TASK.exec(line);
		const title = line
			.replace(TASK, "")
			.replace(LIST, "")
			.replace(DATED, "$1")
			.replace(/^#+\s+/, "")
			.replace(/\s+/g, " ")
			.trim();
		out.push({
			path,
			table: pageTitle,
			row: "",
			title: title || pageTitle,
			start: m[2],
			kind: task ? "task" : "date",
			done: task ? task[1] !== " " : undefined,
			line: i + 1,
		});
	});
	return out;
}

// --- With a Quire server -------------------------------------------------------

export class ServerBackend implements Backend {
	readonly remote = true;

	constructor(
		private readonly plugin: QuirePlugin,
		private readonly files: FilesBackend,
	) {}

	/** Quire's spaces, headings and page order; when Quire can't be reached, the copies kept in the vault. */
	async refreshMeta(): Promise<void> {
		const { client, state } = this.plugin;
		try {
			const [spaces, sections, tree] = await Promise.all([client.spaces(), client.sections(), client.tree()]);
			state.meta = {
				spaces,
				sections,
				order: tree.order ?? {},
				databases: tree.notes.filter((n) => n.kind === "database").map((n) => n.path),
			};
		} catch (err) {
			if (!(err instanceof UnreachableError)) throw err;
			// Databases are known from Quire's tree, so keep the ones learned at the last sync.
			const databases = state.meta.databases;
			await this.files.refreshMeta();
			state.meta.databases = [...new Set([...databases, ...state.meta.databases])];
		}
	}

	// Each change goes to Quire straight away and into the vault's copy of
	// Quire's files, so it's there in local-only mode too. When Quire can't
	// be reached, only the vault's copy changes, and the next sync sends it.
	// Anything else Quire refuses is passed on, and nothing changes here.

	async updateSpace(name: string, changes: { description?: string; color?: string; icon?: string }): Promise<void> {
		await this.unlessOffline(() => this.plugin.client.updateSpace(name, changes));
		await this.files.updateSpace(name, changes);
	}

	async arrangeSpaces(names: string[], sections: SpaceSection[]): Promise<void> {
		await this.unlessOffline(() => this.plugin.client.arrangeSpaces(names, sections));
		await this.files.arrangeSpaces(names, sections);
	}

	async reorderPage(base: string, beforeBase: string): Promise<void> {
		await this.unlessOffline(() => this.plugin.client.reorder(base + ".md", parentOf(base), beforeBase ? beforeBase + ".md" : ""));
		await this.files.reorderPage(base, beforeBase);
	}

	/** Runs a call to Quire, treating "can't reach Quire" as fine: the next sync catches up. */
	private async unlessOffline(call: () => Promise<unknown>): Promise<void> {
		try {
			await call();
		} catch (err) {
			if (!(err instanceof UnreachableError)) throw err;
		}
	}

	/** Quire's calendar; when the server can't be reached, the dated lines on this device. */
	async calendar(from: string, to: string): Promise<{ events: CalendarEvent[]; note?: string }> {
		try {
			return { events: await this.plugin.client.calendar(from, to) };
		} catch (err) {
			if (!(err instanceof UnreachableError)) throw err;
			const local = await this.files.calendar(from, to);
			return { events: local.events, note: "Can't reach Quire, so this shows dated lines from this device's pages only." };
		}
	}
}

// --- Local only: Quire's files in the vault --------------------------------------

export class FilesBackend implements Backend {
	readonly remote = false;

	constructor(private readonly plugin: QuirePlugin) {}

	private get app(): App {
		return this.plugin.app;
	}

	/** The vault path of a Quire path ("" is the Quire folder itself). */
	private vaultPath(quirePath: string): string {
		const { root } = this.plugin.paths;
		if (quirePath === "") return root;
		return normalizePath(this.plugin.paths.toVault(quirePath));
	}

	private async readJson<T>(quirePath: string): Promise<T | null> {
		const path = this.vaultPath(quirePath);
		try {
			if (!(await this.app.vault.adapter.exists(path))) return null;
			return JSON.parse(await this.app.vault.adapter.read(path)) as T;
		} catch {
			return null; // Missing or unreadable means "none", as in Quire.
		}
	}

	private async writeJson(quirePath: string, value: unknown): Promise<void> {
		await this.app.vault.adapter.write(this.vaultPath(quirePath), JSON.stringify(value, null, 2));
	}

	private rootFolder(): TFolder | null {
		const root = this.plugin.paths.root;
		const f = root === "" ? this.app.vault.getRoot() : this.app.vault.getAbstractFileByPath(root);
		return f instanceof TFolder ? f : null;
	}

	/** Top-level folders that are spaces. */
	private spaceNames(): string[] {
		return (this.rootFolder()?.children ?? [])
			.filter((c): c is TFolder => c instanceof TFolder && isValidName(c.name) && c.name !== ATTACHMENTS_DIR)
			.map((c) => c.name);
	}

	/** Names in a saved order first (dropping ones that are gone), then the rest alphabetically. */
	private ordered(names: string[], saved: string[] | null): string[] {
		const listed = (saved ?? []).filter((n, i, all) => names.includes(n) && all.indexOf(n) === i);
		return [...listed, ...names.filter((n) => !listed.includes(n)).sort(naturalCompare)];
	}

	async refreshMeta(): Promise<void> {
		const names = this.spaceNames();
		const order = this.ordered(names, await this.readJson<string[]>(ORDER_FILE));
		const rawSections = (await this.readJson<SpaceSection[]>(SECTIONS_FILE)) ?? [];
		const used = new Set<string>();
		const sections: SpaceSection[] = rawSections
			.filter((s) => typeof s?.name === "string" && s.name.trim())
			.map((s) => ({
				name: s.name.trim(),
				spaces: (s.spaces ?? []).filter((n) => names.includes(n) && !used.has(n) && (used.add(n), true)),
			}));
		const sectionOf = new Map(sections.flatMap((s) => s.spaces.map((n) => [n, s.name] as const)));

		const spaces: Space[] = [];
		for (const name of order) {
			const meta = (await this.readJson<{ description?: string; color?: string; icon?: string }>(`${name}/${SPACE_FILE}`)) ?? {};
			spaces.push({
				name,
				description: meta.description ?? "",
				color: meta.color && HEX_COLOUR.test(meta.color) ? meta.color.toLowerCase() : defaultColor(name),
				icon: meta.icon || undefined,
				section: sectionOf.get(name),
				pages: 0,
				updated: 0,
			});
		}

		// Each folder's page order, and which pages are databases.
		const pageOrder: QuireMeta["order"] = {};
		const databases: string[] = [];
		const walk = async (folder: TFolder) => {
			const q = this.plugin.paths.toQuire(folder.path);
			if (q === null) return;
			const saved = await this.readJson<string[]>(`${q}/${ORDER_FILE}`);
			if (saved?.length) pageOrder[q] = saved;
			for (const child of folder.children) {
				if (child instanceof TFolder) await walk(child);
				else if (child instanceof TFile && child.extension === "md") {
					const cq = this.plugin.paths.toQuire(child.path);
					if (cq && isSyncablePage(cq) && this.app.metadataCache.getFileCache(child)?.frontmatter?.database === true) databases.push(cq);
				}
			}
		};
		for (const name of names) {
			const f = this.app.vault.getAbstractFileByPath(this.vaultPath(name));
			if (f instanceof TFolder) await walk(f);
		}

		this.plugin.state.meta = { spaces, sections, order: pageOrder, databases };
	}

	async updateSpace(name: string, changes: { description?: string; color?: string; icon?: string }): Promise<void> {
		const current = (await this.readJson<Record<string, string>>(`${name}/${SPACE_FILE}`)) ?? {};
		const next: Record<string, string> = { description: current.description ?? "", color: current.color ?? defaultColor(name) };
		if (current.icon) next.icon = current.icon;
		if (changes.description !== undefined) next.description = changes.description.split(/\s+/).filter(Boolean).join(" ").slice(0, 280);
		if (changes.color !== undefined && HEX_COLOUR.test(changes.color)) next.color = changes.color.toLowerCase();
		if (changes.icon !== undefined) {
			if (changes.icon) next.icon = changes.icon;
			else delete next.icon;
		}
		await this.writeJson(`${name}/${SPACE_FILE}`, next);
	}

	async arrangeSpaces(names: string[], sections: SpaceSection[]): Promise<void> {
		// As Quire does: the order file lists every space as the menu shows them.
		const sectioned = sections.flatMap((s) => s.spaces);
		await this.writeJson(ORDER_FILE, [...names.filter((n) => !sectioned.includes(n)), ...sectioned]);
		await this.writeJson(SECTIONS_FILE, sections);
	}

	async reorderPage(base: string, beforeBase: string): Promise<void> {
		const folder = parentOf(base);
		const name = base.slice(folder.length + 1);
		const siblings = this.plugin.pages.tree(folder).map((n) => n.title).filter((n) => n !== name);
		const before = beforeBase ? beforeBase.slice(folder.length + 1) : "";
		const at = before ? siblings.indexOf(before) : -1;
		siblings.splice(at < 0 ? siblings.length : at, 0, name);
		await this.writeJson(`${folder}/${ORDER_FILE}`, siblings);
		// Remember the folder, so the next sync with Quire sends its new order.
		const dirty = this.plugin.state.metaDirty;
		if (!dirty.includes(orderKey(folder))) dirty.push(orderKey(folder));
	}

	/** Dated lines from the pages here (database rows need a Quire server to place on dates). */
	async calendar(from: string, to: string): Promise<{ events: CalendarEvent[]; note?: string }> {
		const events: CalendarEvent[] = [];
		for (const file of this.app.vault.getMarkdownFiles()) {
			const q = this.plugin.paths.toQuire(file.path);
			if (q === null || !isSyncablePage(q)) continue;
			const text = await this.app.vault.cachedRead(file);
			if (!text.includes("@")) continue;
			events.push(...datedLines(q, titleOf(q), text, from, to));
		}
		return { events };
	}
}
