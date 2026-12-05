// Quire's Home and space overview pages, built from the local files so they
// work offline.
//   Home:     a greeting, a card per space (grouped by section heading) and
//             the pages changed most recently across all spaces.
//   Overview: one space's name and description, its recently changed pages,
//             and [[links]] to pages that don't exist yet, each with a button
//             to create it.

import { debounce, ItemView, Notice, setIcon, TFile, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import type QuirePlugin from "../main";
import { isSyncablePage, parentOf, spaceOf, titleOf } from "../paths";
import { orderedSpaces, promptNewPage, promptNewSpace } from "./prompts";
import { renderSpaceAvatar } from "./sidebar";
import {
	addSection,
	layoutOf,
	MAX_SECTIONS,
	moveSection,
	moveSpace,
	orderOf,
	removeSection,
	renameSection,
	sectionNameProblem,
	type GroupRef,
	type SpaceLayout,
} from "./space-layout";

/** The drag data type for a space card, so other drags (files, text) are ignored. */
const SPACE_DRAG = "application/x-quire-space";

export const OVERVIEW_VIEW = "quire-overview";

/** "3 min ago", "yesterday", "12 Nov": how long since a time, briefly. */
export function relativeTime(ms: number): string {
	const minutes = Math.round((Date.now() - ms) / 60000);
	if (minutes < 1) return "just now";
	if (minutes < 60) return `${minutes} min ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 24) return `${hours} h ago`;
	const days = Math.round(hours / 24);
	if (days === 1) return "yesterday";
	if (days < 7) return `${days} days ago`;
	return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** Morning, afternoon or evening. */
function greeting(): string {
	const h = new Date().getHours();
	return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

export class QuireOverviewView extends ItemView {
	/** The space shown, or "" for Home. */
	private space = "";

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: QuirePlugin,
	) {
		super(leaf);
	}

	getViewType(): string {
		return OVERVIEW_VIEW;
	}

	getDisplayText(): string {
		return this.space || "Quire";
	}

	override getIcon(): string {
		return this.space ? "house" : "layout-grid";
	}

	override async setState(state: { space?: string }, result: ViewStateResult): Promise<void> {
		this.space = state?.space ?? "";
		await super.setState(state, result);
		this.render();
	}

	override getState(): Record<string, unknown> {
		return { space: this.space };
	}

	override async onOpen(): Promise<void> {
		// Indexing finishes often during a sync; redraw at most every couple of seconds.
		const renderSoon = debounce(() => this.render(), 2000, false);
		this.registerEvent(this.app.metadataCache.on("resolved", renderSoon));
		this.render();
	}

	/** The Quire pages here, newest first, optionally in one space. */
	private recentPages(space: string, limit: number): { file: TFile; path: string }[] {
		const out: { file: TFile; path: string }[] = [];
		for (const file of this.app.vault.getMarkdownFiles()) {
			const q = this.plugin.paths.toQuire(file.path);
			if (q === null || !isSyncablePage(q) || (space && spaceOf(q) !== space)) continue;
			out.push({ file, path: q });
		}
		return out.sort((a, b) => b.file.stat.mtime - a.file.stat.mtime).slice(0, limit);
	}

	render(): void {
		const root = this.contentEl;
		root.empty();
		root.addClass("quire-overview");
		const inner = root.createDiv({ cls: "quire-overview-inner" });
		if (this.space) this.renderSpace(inner, this.space);
		else this.renderHome(inner);
	}

	// --- Home ------------------------------------------------------------------------

	private renderHome(root: HTMLElement): void {
		root.createEl("h1", { text: greeting() });
		const layout = this.layout();

		root.createDiv({
			text: "Drag spaces to reorder them or move them under a heading. Click a heading to rename it.",
			cls: "quire-muted quire-home-hint",
		});
		this.renderGroup(root, layout, null);
		layout.sections.forEach((_, i) => this.renderGroup(root, layout, i));

		const add = root.createEl("button", { cls: "quire-add-section" });
		setIcon(add.createSpan({ cls: "quire-icon" }), "heading");
		add.createSpan({ text: "Add section" });
		add.disabled = layout.sections.length >= MAX_SECTIONS;
		add.onclick = () => void this.saveLayout(addSection(layout));

		root.createEl("h3", { text: "Recently updated", cls: "quire-section-heading" });
		this.renderRecent(root, this.recentPages("", 12), true);
	}

	/** The spaces here and Quire's headings, as a layout to arrange. */
	private layout(): SpaceLayout {
		const meta = this.plugin.state.meta;
		const local = orderedSpaces(this.plugin);
		const known = meta.spaces.map((s) => s.name).filter((n) => local.includes(n));
		// Spaces made here that Quire doesn't have yet go last.
		return layoutOf([...known, ...local.filter((n) => !known.includes(n))], meta.sections);
	}

	/** The spaces under no heading (group null), or one section with its heading controls. */
	private renderGroup(root: HTMLElement, layout: SpaceLayout, ref: GroupRef): void {
		if (ref !== null) this.renderSectionHeading(root, layout, ref);
		const names = ref === null ? layout.loose : layout.sections[ref].spaces;
		const grid = root.createDiv({ cls: "quire-cards" });
		names.forEach((name, i) => this.renderCard(grid, name, layout, ref, i));
		if (ref === null) {
			const add = grid.createDiv({ cls: "quire-card quire-card-new" });
			setIcon(add.createSpan({ cls: "quire-icon" }), "plus");
			add.createSpan({ text: "New space" });
			add.onclick = () => promptNewSpace(this.plugin);
		} else if (!names.length) {
			grid.createDiv({ text: "Drag spaces here", cls: "quire-card quire-card-empty" });
		}
		// Dropping on the group's empty space puts the space at its end.
		grid.ondragover = (e) => {
			if (!e.dataTransfer?.types.includes(SPACE_DRAG)) return;
			e.preventDefault();
			grid.addClass("is-drop-target");
		};
		grid.ondragleave = (e) => {
			if (e.target === grid) grid.removeClass("is-drop-target");
		};
		grid.ondrop = (e) => {
			grid.removeClass("is-drop-target");
			const name = e.dataTransfer?.getData(SPACE_DRAG);
			if (!name) return;
			e.preventDefault();
			void this.saveLayout(moveSpace(layout, name, ref, names.filter((n) => n !== name).length));
		};
	}

	private renderSectionHeading(root: HTMLElement, layout: SpaceLayout, index: number): void {
		const head = root.createDiv({ cls: "quire-section-head" });
		const title = head.createEl("h3", { text: layout.sections[index].name, cls: "quire-section-heading", attr: { "aria-label": "Click to rename" } });
		title.onclick = () => {
			const input = createEl("input", { type: "text", value: layout.sections[index].name, cls: "quire-section-input" });
			title.replaceWith(input);
			input.focus();
			input.select();
			let done = false;
			const finish = (commit: boolean) => {
				if (done) return;
				done = true;
				const problem = commit ? sectionNameProblem(layout, index, input.value) : null;
				if (problem) new Notice(problem);
				if (commit && !problem && input.value.trim() !== layout.sections[index].name) void this.saveLayout(renameSection(layout, index, input.value));
				else this.render();
			};
			input.onkeydown = (e) => {
				if (e.key === "Enter") finish(true);
				if (e.key === "Escape") finish(false);
			};
			input.onblur = () => finish(true);
		};
		const actions = head.createDiv({ cls: "quire-actions" });
		const button = (icon: string, label: string, disabled: boolean, onClick: () => void) => {
			const b = actions.createDiv({ cls: "clickable-icon", attr: { "aria-label": label } });
			setIcon(b, icon);
			if (disabled) b.addClass("is-disabled");
			else b.onclick = onClick;
		};
		button("arrow-up", "Move section up", index === 0, () => void this.saveLayout(moveSection(layout, index, -1)));
		button("arrow-down", "Move section down", index === layout.sections.length - 1, () => void this.saveLayout(moveSection(layout, index, 1)));
		button("x", "Remove heading (its spaces stay)", false, () => void this.saveLayout(removeSection(layout, index)));
	}

	private renderCard(grid: HTMLElement, name: string, layout: SpaceLayout, ref: GroupRef, index: number): void {
		const meta = this.plugin.state.meta.spaces.find((s) => s.name === name);
		const card = grid.createDiv({ cls: "quire-card quire-space-card" });
		const head = card.createDiv({ cls: "quire-card-head" });
		renderSpaceAvatar(head, name, meta, 32);
		const text = head.createDiv();
		text.createDiv({ text: name, cls: "quire-card-title" });
		const pages = this.recentPages(name, Infinity);
		const latest = pages[0];
		text.createDiv({
			text: `${pages.length} page${pages.length === 1 ? "" : "s"}${latest ? ` · updated ${relativeTime(latest.file.stat.mtime)}` : ""}`,
			cls: "quire-muted",
		});
		if (meta?.description) card.createDiv({ text: meta.description, cls: "quire-card-desc" });
		card.onclick = () => this.plugin.openOverview(name);

		// Drag to arrange: drop on the left half of a card to go before it, the right half after.
		card.draggable = true;
		card.ondragstart = (e) => {
			e.dataTransfer?.setData(SPACE_DRAG, name);
			card.addClass("is-dragging");
		};
		card.ondragend = () => card.removeClass("is-dragging");
		const after = (e: DragEvent) => {
			const rect = card.getBoundingClientRect();
			return e.clientX > rect.left + rect.width / 2;
		};
		card.ondragover = (e) => {
			if (!e.dataTransfer?.types.includes(SPACE_DRAG)) return;
			e.preventDefault();
			e.stopPropagation();
			card.removeClass("drop-before", "drop-after");
			card.addClass(after(e) ? "drop-after" : "drop-before");
		};
		card.ondragleave = () => card.removeClass("drop-before", "drop-after");
		card.ondrop = (e) => {
			card.removeClass("drop-before", "drop-after");
			const dragged = e.dataTransfer?.getData(SPACE_DRAG);
			if (!dragged || dragged === name) return;
			e.preventDefault();
			e.stopPropagation();
			const names = ref === null ? layout.loose : layout.sections[ref].spaces;
			// Positions count without the dragged space, which may be earlier in this group.
			let at = index + (after(e) ? 1 : 0);
			const from = names.indexOf(dragged);
			if (from >= 0 && from < at) at--;
			void this.saveLayout(moveSpace(layout, dragged, ref, at));
		};
	}

	/**
	 * Shows a new arrangement at once, then saves it to Quire. If Quire
	 * refuses or can't be reached, the arrangement from Quire comes back.
	 */
	private async saveLayout(layout: SpaceLayout): Promise<void> {
		const meta = this.plugin.state.meta;
		const order = orderOf(layout);
		const known = meta.spaces.filter((s) => order.includes(s.name));
		meta.spaces = [...order.map((n) => known.find((s) => s.name === n)).filter((s) => s !== undefined), ...meta.spaces.filter((s) => !order.includes(s.name))];
		meta.sections = layout.sections;
		this.plugin.refreshViews();
		this.render();
		try {
			// Only spaces Quire has can be arranged; ones made here join after the next sync.
			const inQuire = new Set(known.map((s) => s.name));
			await this.plugin.backend.arrangeSpaces(
				order.filter((n) => inQuire.has(n)),
				layout.sections.map((s) => ({ name: s.name, spaces: s.spaces.filter((n) => inQuire.has(n)) })),
			);
		} catch (err) {
			new Notice(`Couldn't save the arrangement: ${err instanceof Error ? err.message : err}`);
		}
		try {
			await this.plugin.refreshSpaces();
		} catch {
			// Offline: keep showing the arrangement; it's saved next time Quire answers.
		}
		this.render();
	}

	// --- Space overview ------------------------------------------------------------------

	private renderSpace(root: HTMLElement, space: string): void {
		const meta = this.plugin.state.meta.spaces.find((s) => s.name === space);
		const head = root.createDiv({ cls: "quire-overview-head" });
		renderSpaceAvatar(head, space, meta, 48);
		const title = head.createDiv({ cls: "quire-overview-title" });
		title.createEl("h1", { text: space });
		const recent = this.recentPages(space, Infinity);
		title.createDiv({ text: meta?.description || `${recent.length} page${recent.length === 1 ? "" : "s"}`, cls: "quire-muted" });
		const actions = head.createDiv({ cls: "quire-actions" });
		const button = (icon: string, label: string, onClick: () => void, cta = false) => {
			const b = actions.createEl("button", { cls: cta ? "mod-cta" : "" });
			setIcon(b.createSpan({ cls: "quire-icon" }), icon);
			b.createSpan({ text: label });
			b.onclick = onClick;
		};
		button("settings-2", "Settings", () => this.plugin.openSpaceSettings(space));
		button("file-plus-2", "New page", () => promptNewPage(this.plugin, space), true);

		if (!recent.length) {
			const empty = root.createDiv({ cls: "quire-empty" });
			empty.createEl("p", { text: "This space has no pages yet." });
			return;
		}

		root.createEl("h3", { text: "Recently updated", cls: "quire-section-heading" });
		this.renderRecent(root, recent.slice(0, 15), false);
		this.renderMissingLinks(root, space);
	}

	private renderRecent(root: HTMLElement, pages: { file: TFile; path: string }[], showSpace: boolean): void {
		const list = root.createDiv({ cls: "quire-recent" });
		if (!pages.length) list.createDiv({ text: "Nothing yet.", cls: "quire-muted" });
		for (const { file, path } of pages) {
			const row = list.createDiv({ cls: "quire-recent-row" });
			setIcon(row.createSpan({ cls: "quire-icon" }), this.plugin.pages.isDatabase(file) ? "table-2" : "file-text");
			const text = row.createDiv({ cls: "quire-recent-text" });
			text.createDiv({ text: titleOf(path), cls: "quire-recent-title" });
			const parent = parentOf(path);
			const where = parent.includes("/") ? `In ${parent.split("/").slice(1).join(" / ")}` : "";
			if (where) text.createDiv({ text: where, cls: "quire-muted" });
			if (showSpace) row.createSpan({ text: spaceOf(path), cls: "quire-badge" });
			row.createSpan({ text: relativeTime(file.stat.mtime), cls: "quire-muted quire-recent-time" });
			row.onclick = () => this.plugin.openPage(file);
		}
	}

	/** [[Links]] from pages in the space to pages that don't exist yet. */
	private renderMissingLinks(root: HTMLElement, space: string): void {
		const missing = new Map<string, TFile[]>();
		for (const [source, targets] of Object.entries(this.app.metadataCache.unresolvedLinks)) {
			const q = this.plugin.paths.toQuire(source);
			if (q === null || spaceOf(q) !== space || !isSyncablePage(q)) continue;
			const file = this.app.vault.getFileByPath(source);
			if (!file) continue;
			for (const target of Object.keys(targets)) {
				// Links to files (pictures, PDFs) aren't pages.
				if (/\.[a-z0-9]{2,5}$/i.test(target) && !target.toLowerCase().endsWith(".md")) continue;
				missing.set(target, [...(missing.get(target) ?? []), file]);
			}
		}
		if (!missing.size) return;
		root.createEl("h3", { text: `Links to missing pages (${missing.size})`, cls: "quire-section-heading" });
		const list = root.createDiv({ cls: "quire-recent" });
		for (const [target, sources] of [...missing].sort((a, b) => a[0].localeCompare(b[0]))) {
			const row = list.createDiv({ cls: "quire-recent-row quire-missing" });
			setIcon(row.createSpan({ cls: "quire-icon" }), "file-question");
			const text = row.createDiv({ cls: "quire-recent-text" });
			text.createDiv({ text: target, cls: "quire-recent-title" });
			const from = text.createDiv({ cls: "quire-muted" });
			from.appendText("From ");
			sources.slice(0, 5).forEach((f, i) => {
				if (i) from.appendText(", ");
				const a = from.createEl("a", { text: f.basename });
				a.onclick = (e) => {
					e.stopPropagation();
					void this.plugin.openPage(f);
				};
			});
			if (sources.length > 5) from.appendText(` and ${sources.length - 5} more`);
			const create = row.createEl("button", { text: "Create page" });
			create.onclick = async (e) => {
				e.stopPropagation();
				// A link like [[Folder/Name]] says where; a bare name goes at the top of the space.
				const parts = target.split("/");
				const parent = parts.length > 1 ? `${space}/${parts.slice(0, -1).join("/")}` : space;
				await this.plugin.pages.createPage(parent, parts[parts.length - 1]);
			};
		}
	}
}
