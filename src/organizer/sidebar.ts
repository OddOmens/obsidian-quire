// The Quire sidebar, laid out like Quire's own: a space switcher, the
// space's views (Overview, Tasks, Search), then its pages as a tree in
// Quire's order with sub-pages nested under their page. Pages can be
// dragged to reorder them or to nest one under another.

import { ItemView, Menu, setIcon, setTooltip, TFile, type WorkspaceLeaf } from "obsidian";
import type { Space } from "../api/types";
import type { SpaceIconStyle } from "../settings";
import type QuirePlugin from "../main";
import { parentOf, spaceOf } from "../paths";
import { TextPromptModal } from "../ui/modals";
import { HistoryModal, ShareModal, TrashModal } from "../ui/quire-modals";
import type { PageNode } from "./pages";
import { openSpaceMenu } from "./space-menu";
import { orderedSpaces, promptMove, promptNewPage, promptNewSpace } from "./prompts";

export const SIDEBAR_VIEW = "quire-sidebar";

/** Up to two initials for a space without an icon, as Quire shows them. */
function initials(name: string): string {
	const words = name.split(/\s+/).filter(Boolean);
	return (words.length > 1 ? words[0][0] + words[1][0] : name.slice(0, 2)).toUpperCase();
}

/** How space avatars are drawn (Settings → Sidebar → Space icons). */
let avatarStyle: SpaceIconStyle = "icon";

export function setAvatarStyle(style: SpaceIconStyle): void {
	avatarStyle = style;
}

/**
 * Draws a space's coloured square with its icon or initials, as the
 * settings say. With space icons turned off it draws nothing and returns
 * an empty, hidden element.
 */
export function renderSpaceAvatar(parent: HTMLElement, name: string, space: Space | undefined, size = 26): HTMLElement {
	const el = parent.createDiv({ cls: "quire-avatar" });
	if (avatarStyle === "none") {
		el.addClass("is-hidden");
		return el;
	}
	el.style.backgroundColor = space?.color ?? "var(--interactive-accent)";
	el.style.width = el.style.height = `${size}px`;
	if (avatarStyle === "icon" && space?.icon) setIcon(el, space.icon);
	if (!el.querySelector("svg")) el.setText(initials(name));
	return el;
}

/** Where a dragged page lands relative to the row under the pointer. */
type DropZone = "before" | "after" | "inside";

export class QuireSidebarView extends ItemView {
	/** The page being dragged, if any. */
	private dragging: PageNode | null = null;

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: QuirePlugin,
	) {
		super(leaf);
	}

	getViewType(): string {
		return SIDEBAR_VIEW;
	}

	getDisplayText(): string {
		return "Quire";
	}

	override getIcon(): string {
		return "library";
	}

	override async onOpen(): Promise<void> {
		this.registerEvent(this.app.workspace.on("file-open", (file) => void this.revealActive(file)));
		this.render();
	}

	/** The space shown: the remembered one if it still exists, else the first. */
	private currentSpace(spaces: string[]): string {
		const s = this.plugin.settings.currentSpace;
		if (spaces.includes(s)) return s;
		return spaces[0] ?? "";
	}

	/**
	 * When a page opens, switch to its space and expand the pages above it,
	 * as Quire does, then redraw.
	 */
	private async revealActive(file: TFile | null): Promise<void> {
		const q = file ? this.plugin.paths.toQuire(file.path) : null;
		if (q && q.includes("/")) {
			const space = spaceOf(q);
			let changed = false;
			if (this.plugin.settings.currentSpace !== space && this.plugin.pages.localSpaces().includes(space)) {
				this.plugin.settings.currentSpace = space;
				changed = true;
			}
			const parts = q.split("/");
			for (let i = 2; i < parts.length; i++) {
				const ancestor = parts.slice(0, i).join("/");
				if (!this.plugin.settings.expanded.includes(ancestor)) {
					this.plugin.settings.expanded.push(ancestor);
					changed = true;
				}
			}
			if (changed) await this.plugin.saveSettings();
		}
		this.render();
	}

	render(): void {
		const root = this.contentEl;
		const scrollTop = root.querySelector(".quire-tree")?.scrollTop ?? 0;
		root.empty();
		root.addClass("quire-sidebar");

		const spaces = orderedSpaces(this.plugin);
		const space = this.currentSpace(spaces);
		this.renderHeader(root, space);

		if (!space) {
			const empty = root.createDiv({ cls: "quire-empty" });
			empty.createEl("p", {
				text: this.plugin.isSignedIn()
					? "Spaces hold your pages, like a notebook per subject. Sync to bring in your Quire spaces, or make one."
					: "Sign in to Quire in the plugin settings to bring in your spaces.",
			});
			const btn = empty.createEl("button", { text: "Create a space", cls: "mod-cta" });
			btn.onclick = () => promptNewSpace(this.plugin);
			this.renderFooter(root);
			return;
		}

		this.renderNav(root, space);

		const tree = root.createDiv({ cls: "quire-tree" });
		const label = tree.createDiv({ cls: "quire-group-label" });
		label.createSpan({ text: "Pages" });
		const add = label.createDiv({ cls: "clickable-icon" });
		setIcon(add, "plus");
		setTooltip(add, "New page or database");
		add.onclick = (e) => this.openAddMenu(e, space);

		const nodes = this.plugin.pages.tree(space);
		if (!nodes.length) {
			const empty = tree.createDiv({ cls: "quire-empty-pages" });
			empty.appendText("No pages yet. ");
			const link = empty.createEl("a", { text: "Create one" });
			link.onclick = () => promptNewPage(this.plugin, space);
		}
		const activePath = this.app.workspace.getActiveFile()?.path;
		for (const node of nodes) this.renderNode(tree, node, nodes, activePath, 0);
		// Dropping below the last page puts it at the end of the space.
		tree.ondragover = (e) => {
			if (this.dragging && e.target === tree) e.preventDefault();
		};
		tree.ondrop = (e) => {
			if (!this.dragging || e.target !== tree) return;
			e.preventDefault();
			void this.dropAtEnd(space);
		};
		tree.scrollTop = scrollTop;

		this.renderFooter(root);
	}

	private renderHeader(root: HTMLElement, space: string): void {
		const header = root.createDiv({ cls: "quire-header" });
		const picker = header.createDiv({ cls: "quire-space-picker" });
		const meta = this.plugin.state.meta.spaces.find((s) => s.name === space);
		renderSpaceAvatar(picker, space || "?", meta, 24);
		const label = picker.createDiv({ cls: "quire-space-label" });
		label.createDiv({ text: space || "No space", cls: "quire-space-name" });
		// The description shows on the space's overview; here, as in Quire, just the name.
		if (meta?.description) setTooltip(picker, meta.description);
		setIcon(picker.createSpan({ cls: "quire-chevron" }), "chevrons-up-down");
		picker.onclick = () => this.openSpaceMenu(picker);

		const sync = header.createDiv({ cls: "clickable-icon" });
		setIcon(sync, "refresh-cw");
		setTooltip(sync, "Sync now");
		sync.onclick = () => this.plugin.syncNow(true);
	}

	/** Overview, Tasks and Search, as in Quire's sidebar. */
	private renderNav(root: HTMLElement, space: string): void {
		const nav = root.createDiv({ cls: "quire-nav" });
		const item = (icon: string, text: string, onClick: () => void) => {
			const row = nav.createDiv({ cls: "quire-row" });
			setIcon(row.createSpan({ cls: "quire-icon" }), icon);
			row.createSpan({ text, cls: "quire-title" });
			row.onclick = onClick;
		};
		const show = this.plugin.settings.sidebarItems;
		if (show.overview) item("house", "Overview", () => this.plugin.openOverview(space));
		if (show.graph) item("network", "Graph", () => this.plugin.openGraph(space));
		if (show.tasks) item("list-todo", "Tasks", () => this.plugin.openTasks(space));
		if (show.calendar) item("calendar-days", "Calendar", () => this.plugin.openCalendar());
		if (show.search) item("search", "Search", () => this.plugin.openSearch());
		if (!nav.childElementCount) nav.remove();
	}

	private renderFooter(root: HTMLElement): void {
		const footer = root.createDiv({ cls: "quire-footer" });
		const conflicts = Object.keys(this.plugin.state.conflicts).length;
		if (conflicts) {
			const warn = footer.createDiv({ cls: "quire-conflicts" });
			setIcon(warn.createSpan({ cls: "quire-icon" }), "alert-triangle");
			warn.createSpan({ text: `${conflicts} page${conflicts === 1 ? "" : "s"} changed in both places` });
			warn.onclick = () => this.plugin.openConflicts();
		}
		footer.createDiv({ text: this.plugin.statusText(), cls: "quire-status" });
	}

	/** Quire's space switcher drop-down, under the space name. */
	private openSpaceMenu(anchor: HTMLElement): void {
		const spaces = orderedSpaces(this.plugin);
		openSpaceMenu(this.plugin, anchor, spaces, this.currentSpace(spaces), {
			showSpace: (name) => void this.showSpace(name),
			allSpaces: () => void this.plugin.openOverview(""),
			newSpace: () => promptNewSpace(this.plugin),
			arrange: () => void this.plugin.openOverview(""),
			settings: (name) => this.plugin.openSpaceSettings(name),
			deleteSpace: (name) => this.plugin.confirmDeleteSpace(name),
			// Quire's trash is on the server; without one, deleted files are in Obsidian's trash.
			trash: this.plugin.isSignedIn() ? () => new TrashModal(this.app, this.plugin).open() : undefined,
		});
	}

	private openAddMenu(e: MouseEvent, parentBase: string): void {
		const menu = new Menu();
		menu.addItem((i) => i.setTitle("New page").setIcon("file-plus-2").onClick(() => promptNewPage(this.plugin, parentBase)));
		// Databases are made in Quire's web app, so this needs a server to open.
		if (this.plugin.isSignedIn()) {
			menu.addItem((i) =>
				i
					.setTitle("New database… (in Quire)")
					.setIcon("table-2")
					.onClick(() => window.open(this.plugin.client.spaceUrl(spaceOf(parentBase)))),
			);
		}
		menu.showAtMouseEvent(e);
	}

	async showSpace(name: string): Promise<void> {
		this.plugin.settings.currentSpace = name;
		await this.plugin.saveSettings();
		this.render();
	}

	private renderNode(parent: HTMLElement, node: PageNode, siblings: PageNode[], activePath: string | undefined, depth: number): void {
		const expanded = this.plugin.settings.expanded.includes(node.base);
		const row = parent.createDiv({ cls: "quire-row quire-page" });
		row.style.paddingLeft = `${depth * 14 + 4}px`;
		if (node.file && node.file.path === activePath) row.addClass("is-active");
		if (!node.file) row.addClass("is-virtual");

		const chevron = row.createSpan({ cls: "quire-chevron-toggle" });
		if (node.children.length) {
			setIcon(chevron, expanded ? "chevron-down" : "chevron-right");
			chevron.onclick = (e) => {
				e.stopPropagation();
				void this.toggle(node.base);
			};
		} else {
			chevron.createSpan({ cls: "quire-dot" });
		}
		if (node.isDatabase) setIcon(row.createSpan({ cls: "quire-icon" }), "table-2");
		row.createSpan({ text: node.title, cls: "quire-title" });
		if (this.plugin.state.conflicts[node.base + ".md"]) setIcon(row.createSpan({ cls: "quire-icon quire-warn" }), "alert-triangle");

		// Hover actions, as in Quire: the page menu and "add a sub-page".
		const actions = row.createDiv({ cls: "quire-row-actions" });
		const more = actions.createDiv({ cls: "clickable-icon" });
		setIcon(more, "more-horizontal");
		setTooltip(more, "More");
		more.onclick = (e) => {
			e.stopPropagation();
			this.openNodeMenu(e, node, siblings);
		};
		const plus = actions.createDiv({ cls: "clickable-icon" });
		setIcon(plus, "plus");
		setTooltip(plus, "Add a sub-page");
		plus.onclick = (e) => {
			e.stopPropagation();
			promptNewPage(this.plugin, node.base);
		};

		row.onclick = (e) => this.openNode(node, e.metaKey || e.ctrlKey);
		row.oncontextmenu = (e) => {
			e.preventDefault();
			this.openNodeMenu(e, node, siblings);
		};
		this.makeDraggable(row, node, siblings);

		if (expanded) for (const child of node.children) this.renderNode(parent, child, node.children, activePath, depth + 1);
	}

	// --- Drag and drop -----------------------------------------------------------

	private makeDraggable(row: HTMLElement, node: PageNode, siblings: PageNode[]): void {
		row.draggable = true;
		let expandTimer: number | null = null;
		const clear = () => {
			row.removeClass("drop-before", "drop-after", "drop-inside");
			if (expandTimer !== null) window.clearTimeout(expandTimer);
			expandTimer = null;
		};
		const zoneAt = (e: DragEvent): DropZone => {
			const rect = row.getBoundingClientRect();
			const y = (e.clientY - rect.top) / rect.height;
			return y < 0.25 ? "before" : y > 0.75 ? "after" : "inside";
		};

		row.ondragstart = (e) => {
			this.dragging = node;
			e.dataTransfer?.setData("text/plain", `[[${node.title}]]`);
			row.addClass("is-dragging");
		};
		row.ondragend = () => {
			this.dragging = null;
			row.removeClass("is-dragging");
		};
		row.ondragover = (e) => {
			const dragged = this.dragging;
			if (!dragged || !this.canDrop(dragged, node)) return;
			e.preventDefault();
			const zone = zoneAt(e);
			row.removeClass("drop-before", "drop-after", "drop-inside");
			row.addClass(`drop-${zone}`);
			// Hovering over a collapsed page for a moment opens it.
			if (zone === "inside" && node.children.length && expandTimer === null && !this.plugin.settings.expanded.includes(node.base)) {
				expandTimer = window.setTimeout(() => void this.toggle(node.base), 600);
			}
		};
		row.ondragleave = clear;
		row.ondrop = (e) => {
			const dragged = this.dragging;
			const zone = zoneAt(e);
			clear();
			if (!dragged || !this.canDrop(dragged, node)) return;
			e.preventDefault();
			e.stopPropagation();
			void this.drop(dragged, node, zone, siblings);
		};
	}

	/** A page can't be dropped on itself or into its own sub-pages. */
	private canDrop(dragged: PageNode, target: PageNode): boolean {
		return dragged.base !== target.base && !target.base.startsWith(dragged.base + "/");
	}

	private async drop(dragged: PageNode, target: PageNode, zone: DropZone, siblings: PageNode[]): Promise<void> {
		if (zone === "inside") {
			await this.plugin.pages.movePage(dragged, `${target.base}/${dragged.title}`);
			if (!this.plugin.settings.expanded.includes(target.base)) await this.toggle(target.base);
			return;
		}
		const parent = parentOf(target.base);
		if (parentOf(dragged.base) !== parent) {
			// A different parent: move it there. It lands in Quire's order on the next sync.
			await this.plugin.pages.movePage(dragged, `${parent}/${dragged.title}`);
			return;
		}
		const others = siblings.filter((s) => s.base !== dragged.base);
		const index = others.findIndex((s) => s.base === target.base);
		const before = zone === "before" ? target.base : (others[index + 1]?.base ?? "");
		await this.plugin.reorderPage(dragged.base, before);
	}

	private async dropAtEnd(space: string): Promise<void> {
		const dragged = this.dragging;
		if (!dragged) return;
		if (parentOf(dragged.base) === space) await this.plugin.reorderPage(dragged.base, "");
		else await this.plugin.pages.movePage(dragged, `${space}/${dragged.title}`);
	}

	// --- Opening and menus -----------------------------------------------------------

	private async toggle(base: string): Promise<void> {
		const list = this.plugin.settings.expanded;
		const i = list.indexOf(base);
		if (i >= 0) list.splice(i, 1);
		else list.push(base);
		await this.plugin.saveSettings();
		this.render();
	}

	private async openNode(node: PageNode, newTab: boolean): Promise<void> {
		if (node.isDatabase && node.file) {
			await this.plugin.openDatabase(node.file, newTab);
			return;
		}
		if (node.file) {
			await this.app.workspace.getLeaf(newTab).openFile(node.file);
			return;
		}
		// A folder of sub-pages with no page of its own: expand it.
		if (!this.plugin.settings.expanded.includes(node.base)) await this.toggle(node.base);
	}

	private openNodeMenu(e: MouseEvent, node: PageNode, siblings: PageNode[]): void {
		const menu = new Menu();
		const index = siblings.indexOf(node);
		menu.addItem((i) => i.setTitle("Add sub-page").setIcon("file-plus-2").onClick(() => promptNewPage(this.plugin, node.base)));
		if (node.file) {
			menu.addItem((i) => i.setTitle("Open in new tab").setIcon("file-plus").onClick(() => this.openNode(node, true)));
			if (node.isDatabase) {
				menu.addItem((i) => i.setTitle("Edit page text").setIcon("pencil").onClick(() => this.app.workspace.getLeaf(false).openFile(node.file as TFile)));
			}
		}
		menu.addSeparator();
		menu.addItem((i) =>
			i
				.setTitle("Rename…")
				.setIcon("pencil")
				.onClick(() =>
					new TextPromptModal(this.app, "Rename page", node.title, "Rename", (title) =>
						this.plugin.pages.movePage(node, `${parentOf(node.base)}/${title}`),
					).open(),
				),
		);
		menu.addItem((i) => i.setTitle("Move up").setIcon("arrow-up").setDisabled(index <= 0).onClick(() => this.plugin.reorderPage(node.base, siblings[index - 1]?.base ?? "")));
		menu.addItem((i) =>
			i
				.setTitle("Move down")
				.setIcon("arrow-down")
				.setDisabled(index >= siblings.length - 1)
				.onClick(() => this.plugin.reorderPage(node.base, siblings[index + 2]?.base ?? "")),
		);
		menu.addItem((i) => i.setTitle("Move to…").setIcon("folder-input").onClick(() => promptMove(this.plugin, node)));
		menu.addItem((i) => i.setTitle("Copy link").setIcon("copy").onClick(() => this.plugin.copyLink(node.base)));
		if (node.file && this.plugin.isSignedIn()) {
			menu.addItem((i) => i.setTitle("Page history").setIcon("history").onClick(() => new HistoryModal(this.app, this.plugin, node.base + ".md").open()));
			menu.addItem((i) => i.setTitle("Share…").setIcon("globe").onClick(() => new ShareModal(this.app, this.plugin, node.base + ".md").open()));
		}
		if (node.file) {
			menu.addItem((i) => i.setTitle("Open in Quire").setIcon("external-link").onClick(() => window.open(this.plugin.client.pageUrl(node.base + ".md"))));
		}
		menu.addSeparator();
		menu.addItem((i) => i.setTitle("Delete").setIcon("trash-2").setWarning(true).onClick(() => this.plugin.pages.deletePage(node)));
		menu.showAtMouseEvent(e);
	}
}
