// Quire's command palette (⌘K in Quire): find a page by title (shown with its
// space and parents), jump to a space, run a Quire command, or create a page
// with the text typed.

import { prepareFuzzySearch, setIcon, SuggestModal, TFile, type App } from "obsidian";
import type QuirePlugin from "../main";
import { isSyncablePage, parentOf, spaceOf, titleOf } from "../paths";
import { orderedSpaces, promptNewSpace } from "./prompts";

type SearchItem =
	| { kind: "page"; file: TFile; path: string; score: number }
	| { kind: "space"; name: string; score: number }
	| { kind: "create"; title: string; space: string; score: number }
	| { kind: "command"; label: string; icon: string; run: () => void; score: number };

const MAX_RESULTS = 40;

export class QuireSearchModal extends SuggestModal<SearchItem> {
	constructor(
		app: App,
		private readonly plugin: QuirePlugin,
	) {
		super(app);
		this.setPlaceholder("Search pages, spaces and commands…");
		this.limit = MAX_RESULTS;
	}

	/** The space to create pages in: the open page's, else the sidebar's. */
	private currentSpace(): string {
		const file = this.app.workspace.getActiveFile();
		const q = file ? this.plugin.paths.toQuire(file.path) : null;
		return q && q.includes("/") ? spaceOf(q) : this.plugin.settings.currentSpace;
	}

	private pages(): { file: TFile; path: string }[] {
		const out: { file: TFile; path: string }[] = [];
		for (const file of this.app.vault.getMarkdownFiles()) {
			const q = this.plugin.paths.toQuire(file.path);
			if (q !== null && isSyncablePage(q)) out.push({ file, path: q });
		}
		return out;
	}

	private commands(): SearchItem[] {
		const space = this.currentSpace();
		const cmd = (label: string, icon: string, run: () => void): SearchItem => ({ kind: "command", label, icon, run, score: 0 });
		const list = [
			cmd("New space", "plus", () => promptNewSpace(this.plugin)),
			cmd("Home", "layout-grid", () => this.plugin.openOverview("")),
			cmd("Calendar", "calendar-days", () => this.plugin.openCalendar()),
			cmd("Sync now", "refresh-cw", () => this.plugin.syncNow(true)),
		];
		if (space) {
			list.unshift(
				cmd(`${space} overview`, "house", () => this.plugin.openOverview(space)),
				cmd(`${space} tasks`, "list-todo", () => this.plugin.openTasks(space)),
				cmd(`${space} graph`, "network", () => this.plugin.openGraph(space)),
			);
		}
		return list;
	}

	getSuggestions(query: string): SearchItem[] {
		const q = query.trim();
		if (!q) {
			// Like Quire, an empty search shows recently edited pages.
			const recent = this.pages()
				.sort((a, b) => b.file.stat.mtime - a.file.stat.mtime)
				.slice(0, 10)
				.map((p): SearchItem => ({ kind: "page", ...p, score: 0 }));
			return [...recent, ...this.commands()];
		}
		const match = prepareFuzzySearch(q);
		const pages: SearchItem[] = [];
		for (const p of this.pages()) {
			const r = match(titleOf(p.path));
			if (r) pages.push({ kind: "page", ...p, score: r.score });
		}
		pages.sort((a, b) => b.score - a.score);

		const spaces: SearchItem[] = [];
		for (const name of orderedSpaces(this.plugin)) {
			const r = match(name);
			if (r) spaces.push({ kind: "space", name, score: r.score });
		}
		const commands = this.commands().filter((c) => c.kind === "command" && match(c.label));

		const exact = pages.some((p) => p.kind === "page" && titleOf(p.path).toLowerCase() === q.toLowerCase());
		const space = this.currentSpace();
		const create: SearchItem[] = !exact && space ? [{ kind: "create", title: q, space, score: 0 }] : [];
		return [...pages.slice(0, MAX_RESULTS - 10), ...spaces, ...create, ...commands];
	}

	renderSuggestion(item: SearchItem, el: HTMLElement): void {
		el.addClass("quire-search-item");
		const icon = el.createSpan({ cls: "quire-icon" });
		const text = el.createDiv({ cls: "quire-search-text" });
		switch (item.kind) {
			case "page": {
				setIcon(icon, this.plugin.pages.isDatabase(item.file) ? "table-2" : "file-text");
				text.createDiv({ text: titleOf(item.path) });
				const where = [spaceOf(item.path), ...parentOf(item.path).split("/").slice(1)].join(" › ");
				text.createDiv({ text: where, cls: "quire-muted" });
				break;
			}
			case "space":
				setIcon(icon, this.plugin.state.meta.spaces.find((s) => s.name === item.name)?.icon || "folder");
				text.createDiv({ text: item.name });
				text.createDiv({ text: "Space", cls: "quire-muted" });
				break;
			case "create":
				setIcon(icon, "file-plus-2");
				text.createDiv({ text: `Create "${item.title}"` });
				text.createDiv({ text: `New page in ${item.space}`, cls: "quire-muted" });
				break;
			case "command":
				setIcon(icon, item.icon);
				text.createDiv({ text: item.label });
				break;
		}
	}

	onChooseSuggestion(item: SearchItem): void {
		switch (item.kind) {
			case "page":
				void this.plugin.openPage(item.file);
				return;
			case "space":
				void this.plugin.openOverview(item.name);
				return;
			case "create":
				void this.plugin.pages.createPage(item.space, item.title);
				return;
			case "command":
				item.run();
		}
	}
}
