// Quire's block editor as an Obsidian view, for Quire pages.
//
// The editor is Quire's own (src/quire-editor, copied from Quire's web app):
// Markdown goes in, blocks are edited, and Markdown comes out written the
// way Quire writes it, so a page edited here is the same file Quire would
// save. Obsidian's TextFileView does the file work: loading, saving a moment
// after each change, and reloading when the file changes on disk or by sync.
//
// A database page shows its rows below its text, in Quire's own database
// component, which reads and changes them through the plugin (see
// editor-bridge.ts).
//
// A page with Markdown the editor can't represent (raw HTML blocks,
// footnotes, reference links) opens in Obsidian's Markdown editor instead,
// as Quire opens such pages in its source editor, so saving never drops
// anything.

import { normalizePath, Notice, setIcon, TextFileView, TFile, type WorkspaceLeaf } from "obsidian";
import { createRoot, type Root } from "react-dom/client";
import type { NoteMeta } from "@/lib/api";
import { needsSource, splitFrontmatter } from "@/lib/markdown";
import { Resolver } from "@/lib/notes";
import type { EditorEnv } from "@/editor/extensions";
import type QuirePlugin from "../main";
import { isSyncablePage, isValidName, parentOf, quirePageName, stripMd, titleOf } from "../paths";
import { saveAttachment } from "./attachments";
import { BlockPage } from "./block-page";

export const BLOCK_VIEW = "quire-blocks";

/** "width: full" or "width: narrow" in a page's front matter, which Quire uses for a page's width. */
const WIDTH = /^width:\s*["']?(full|narrow)["']?\s*$/m;
/** "database: true" in a page's front matter, which makes it a database in Quire. */
const DATABASE = /^database:\s*["']?true["']?\s*$/m;

export class QuireBlockView extends TextFileView {
	private root: Root | null = null;
	private frontmatter = "";
	private body = "";
	/** Read mode (false) or editing (true), as Quire's Edit/Read switch. */
	private editing = false;
	private modeAction: HTMLElement | null = null;

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: QuirePlugin,
	) {
		super(leaf);
	}

	getViewType(): string {
		return BLOCK_VIEW;
	}

	override getIcon(): string {
		return this.isDatabase() ? "table-2" : "file-text";
	}

	override getDisplayText(): string {
		return this.file?.basename ?? "Page";
	}

	override async onOpen(): Promise<void> {
		this.contentEl.addClass("quire-block-editor", "quire-editor-scope");
		this.modeAction = this.addAction("pencil", "Edit", () => this.setEditing(!this.editing));
		this.addAction("code-2", "Edit as Markdown", () => void this.plugin.openAsMarkdown(this.leaf));
	}

	override async onClose(): Promise<void> {
		this.unmountEditor();
	}

	/** The page's text, as saved: its front matter as it was, then the editor's Markdown. */
	getViewData(): string {
		return this.frontmatter + this.body;
	}

	setViewData(data: string, clear: boolean): void {
		const [frontmatter, body] = splitFrontmatter(data);
		// Pages the editor can't represent stay in Obsidian's Markdown editor.
		if (needsSource(body)) {
			void this.plugin.openAsMarkdown(this.leaf, "This page uses Markdown the block editor can't show (like raw HTML or footnotes), so it's open as Markdown.");
			return;
		}
		this.frontmatter = frontmatter;
		this.body = body;
		if (clear) {
			// A newly opened page: Read mode unless it's new and empty, as in Quire.
			const file = this.file;
			const isNew = !!file && body.trim() === "" && Date.now() - file.stat.ctime < 10_000;
			this.editing = !this.plugin.settings.openInReadMode || isNew;
			this.unmountEditor();
		}
		this.renderEditor();
	}

	clear(): void {
		this.frontmatter = "";
		this.body = "";
	}

	private setEditing(editing: boolean): void {
		this.editing = editing;
		this.renderEditor();
	}

	private unmountEditor(): void {
		this.root?.unmount();
		this.root = null;
	}

	/**
	 * Whether this page is a database. The page's own front matter is checked
	 * too, since Obsidian's cache of it can lag behind a page that just opened.
	 */
	private isDatabase(): boolean {
		return !!this.file && (this.plugin.pages.isDatabase(this.file) || DATABASE.test(this.frontmatter));
	}

	/** Draws (or updates) the editor with the current text and mode. */
	private renderEditor(): void {
		const file = this.file;
		if (!file) return;
		// The header button shows what it switches to, as Quire's Edit/Read switch does.
		if (this.modeAction) {
			setIcon(this.modeAction, this.editing ? "book-open" : "pencil");
			this.modeAction.setAttr("aria-label", this.editing ? "Read" : "Edit");
		}
		const database = this.isDatabase() ? (this.plugin.paths.toQuire(file.path) ?? undefined) : undefined;
		// Databases use the whole pane unless set to "width: narrow", as in Quire.
		const width = WIDTH.exec(this.frontmatter)?.[1];
		if (!this.root) this.root = createRoot(this.contentEl);
		this.root.render(
			<BlockPage
				title={file.basename}
				markdown={this.body}
				editable={this.editing}
				fullWidth={width === "full" || (!!database && width !== "narrow")}
				database={database}
				env={this.environment(file)}
				onChange={(markdown) => {
					this.body = markdown;
					this.requestSave();
				}}
				onRename={(title) => this.rename(file, title)}
			/>,
		);
	}

	/** Shows the new title after the page is renamed (from its title or anywhere else). */
	override async onRename(file: TFile): Promise<void> {
		await super.onRename(file);
		this.renderEditor();
	}

	/** Renames the page from its title, keeping its sub-pages with it, as the sidebar's Rename does. */
	private async rename(file: TFile, title: string): Promise<boolean> {
		const { pages } = this.plugin;
		const base = pages.baseOf(file);
		const name = quirePageName(title);
		if (base === null || !isValidName(name)) return false;
		if (name === file.basename) return true;
		try {
			await this.save();
			await pages.movePage(
				{ base, title: file.basename, file, folder: pages.subFolder(base), isDatabase: this.isDatabase(), children: [] },
				parentOf(base) ? `${parentOf(base)}/${name}` : name,
			);
		} catch (err) {
			new Notice(`Couldn't rename: ${err instanceof Error ? err.message : String(err)}`);
			return false;
		}
		return file.basename === name;
	}

	/** What Quire's editor needs from its surroundings, answered from Obsidian. */
	private environment(file: TFile): Omit<EditorEnv, "slashItems"> {
		const { plugin } = this;
		const app = this.app;
		const path = plugin.paths.toQuire(file.path) ?? file.path;
		const pages: NoteMeta[] = [];
		for (const f of app.vault.getMarkdownFiles()) {
			const q = plugin.paths.toQuire(f.path);
			if (q === null || !isSyncablePage(q)) continue;
			pages.push({ path: q, title: titleOf(q), folder: q.slice(0, q.lastIndexOf("/")), mtime: f.stat.mtime, size: f.stat.size, rev: "", words: 0, excerpt: "", tags: [] });
		}
		return {
			path,
			pages,
			resolver: new Resolver(pages),
			linkMode: "app",
			fileUrl: (p) => app.vault.adapter.getResourcePath(normalizePath(plugin.paths.toVault(p))),
			openLink: (target, heading) => void app.workspace.openLinkText(heading ? `${target}#${heading}` : target, file.path),
			openTag: (tag) => plugin.searchTag(tag),
			upload: (blob) => saveAttachment(plugin, blob),
			createChild: async (kind) => {
				if (kind === "database") {
					new Notice(plugin.backend.remote ? "Make databases in Quire; they sync here." : "Databases are made in Quire.");
					return undefined;
				}
				const parent = stripMd(path);
				const base = plugin.pages.freePath(parent, "Untitled");
				await plugin.pages.ensureFolder(parent);
				const child = await app.vault.create(normalizePath(plugin.paths.toVault(base + ".md")), "");
				return { target: titleOf(base), open: () => void app.workspace.getLeaf(false).openFile(child) };
			},
			linkPreview: plugin.backend.remote
				? async (url) => {
						try {
							return await plugin.client.linkPreview(url);
						} catch {
							return undefined;
						}
					}
				: undefined,
		};
	}
}
