// Quire's page side panel, in Obsidian's right sidebar: for the open page,
// its headings ("On this page"), its sub-pages, the pages it links to, and
// the pages that link to it.

import { debounce, ItemView, setIcon, TFile, type WorkspaceLeaf } from "obsidian";
import type QuirePlugin from "../main";
import { isSyncablePage, stripMd } from "../paths";
import type { PageNode } from "./pages";

export const PAGE_PANEL_VIEW = "quire-page-panel";

export class QuirePagePanelView extends ItemView {
	private readonly renderSoon = debounce(() => this.render(), 300, true);

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: QuirePlugin,
	) {
		super(leaf);
	}

	getViewType(): string {
		return PAGE_PANEL_VIEW;
	}

	getDisplayText(): string {
		return "Page info";
	}

	override getIcon(): string {
		return "list-tree";
	}

	override async onOpen(): Promise<void> {
		this.registerEvent(this.app.workspace.on("file-open", () => this.render()));
		this.registerEvent(
			this.app.metadataCache.on("changed", (file) => {
				if (file === this.app.workspace.getActiveFile()) this.renderSoon();
			}),
		);
		this.render();
	}

	render(): void {
		const root = this.contentEl;
		root.empty();
		root.addClass("quire-panel");
		const file = this.app.workspace.getActiveFile();
		const q = file ? this.plugin.paths.toQuire(file.path) : null;
		if (!file || q === null || !isSyncablePage(q)) {
			root.createDiv({ text: "Open a Quire page to see its outline and links.", cls: "quire-muted" });
			return;
		}
		this.renderOutline(root, file);
		this.renderSubpages(root, stripMd(q));
		this.renderLinksTo(root, file);
		this.renderLinkedFrom(root, file);
	}

	private section(root: HTMLElement, title: string, count?: number): HTMLElement {
		const el = root.createDiv({ cls: "quire-panel-section" });
		el.createDiv({ text: count === undefined ? title : `${title} (${count})`, cls: "quire-group-label" });
		return el;
	}

	private link(parent: HTMLElement, text: string, onClick: () => void, cls = ""): HTMLElement {
		const a = parent.createDiv({ text, cls: `quire-panel-link ${cls}` });
		a.onclick = onClick;
		return a;
	}

	private renderOutline(root: HTMLElement, file: TFile): void {
		const headings = this.app.metadataCache.getFileCache(file)?.headings ?? [];
		if (!headings.length) return;
		const el = this.section(root, "On this page");
		const top = Math.min(...headings.map((h) => h.level));
		for (const h of headings) {
			const a = this.link(el, h.heading, () => void this.plugin.openPage(file, h.position.start.line));
			a.style.paddingLeft = `${(h.level - top) * 12}px`;
		}
	}

	private renderSubpages(root: HTMLElement, base: string): void {
		const children: PageNode[] = this.plugin.pages.tree(base);
		if (!children.length) return;
		const el = this.section(root, "Sub-pages", children.length);
		for (const child of children) {
			this.link(el, child.title, () => {
				if (child.file) void this.plugin.openPage(child.file);
			});
		}
	}

	private renderLinksTo(root: HTMLElement, file: TFile): void {
		const resolved = Object.keys(this.app.metadataCache.resolvedLinks[file.path] ?? {});
		const unresolved = Object.keys(this.app.metadataCache.unresolvedLinks[file.path] ?? {});
		const pages = resolved.filter((p) => p.toLowerCase().endsWith(".md"));
		if (!pages.length && !unresolved.length) return;
		const el = this.section(root, "Links to", pages.length + unresolved.length);
		for (const path of pages) {
			const target = this.app.vault.getFileByPath(path);
			if (target) this.link(el, target.basename, () => void this.plugin.openPage(target));
		}
		// Links to pages that don't exist yet, shown muted as in Quire.
		for (const name of unresolved) {
			const a = this.link(el, name, () => void this.app.workspace.openLinkText(name, file.path), "is-missing");
			a.setAttr("aria-label", "This page doesn't exist yet; click to create it");
		}
	}

	private renderLinkedFrom(root: HTMLElement, file: TFile): void {
		const sources: TFile[] = [];
		for (const [source, targets] of Object.entries(this.app.metadataCache.resolvedLinks)) {
			if (source === file.path || !targets[file.path]) continue;
			const f = this.app.vault.getFileByPath(source);
			if (f) sources.push(f);
		}
		const el = this.section(root, "Linked from", sources.length);
		if (!sources.length) {
			el.createDiv({ text: "No pages link here yet.", cls: "quire-muted" });
			return;
		}
		for (const source of sources.sort((a, b) => a.basename.localeCompare(b.basename))) {
			const row = this.link(el, "", () => void this.plugin.openPage(source));
			setIcon(row.createSpan({ cls: "quire-icon" }), "file-text");
			row.createSpan({ text: source.basename });
		}
	}
}
