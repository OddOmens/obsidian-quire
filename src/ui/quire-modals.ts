// Dialogs for Quire features that live on the server: page history, the
// trash, share links, space settings and the order of spaces. Each needs a
// connection to Quire, and says so when there isn't one.

import { App, MarkdownRenderer, Modal, Notice, setIcon, Setting, Component } from "obsidian";
import { UnreachableError } from "../api/client";
import type { Revision, Space, TrashItem } from "../api/types";
import type QuirePlugin from "../main";
import { relativeTime } from "../organizer/overview";
import { titleOf } from "../paths";
import { SPACE_COLOURS } from "../backend";

/** A short, friendly message for an error from Quire. */
function problem(err: unknown): string {
	if (err instanceof UnreachableError) return "This needs a connection to Quire, and it can't be reached right now.";
	return err instanceof Error ? err.message : String(err);
}

/** What made a version, in words. */
const SOURCES: Record<string, string> = {
	edit: "Edited",
	external: "Changed outside Quire",
	restore: "Restored",
	conflict: "Kept after a conflict",
	imported: "Imported",
};

/** Lists a page's saved versions, shows any of them, and restores one. */
export class HistoryModal extends Modal {
	private revisions: Revision[] = [];
	private selected: Revision | null = null;
	private readonly previewOwner = new Component();

	constructor(
		app: App,
		private readonly plugin: QuirePlugin,
		/** The page's Quire path. */
		private readonly path: string,
	) {
		super(app);
		this.modalEl.addClass("quire-history-modal");
	}

	override async onOpen(): Promise<void> {
		this.setTitle(`History of "${titleOf(this.path)}"`);
		this.previewOwner.load();
		this.contentEl.createDiv({ text: "Loading versions…", cls: "quire-muted" });
		try {
			this.revisions = (await this.plugin.client.history(this.path)).sort((a, b) => b.updated - a.updated);
		} catch (err) {
			this.contentEl.empty();
			this.contentEl.createDiv({ text: problem(err), cls: "quire-muted" });
			return;
		}
		await this.render();
	}

	private async render(): Promise<void> {
		const { contentEl } = this;
		contentEl.empty();
		if (!this.revisions.length) {
			contentEl.createDiv({ text: "No earlier versions yet. Quire keeps one for each round of edits (edits within ten minutes count as one).", cls: "quire-muted" });
			return;
		}
		const layout = contentEl.createDiv({ cls: "quire-history" });
		const list = layout.createDiv({ cls: "quire-history-list" });
		for (const rev of this.revisions) {
			const row = list.createDiv({ cls: "quire-history-row" });
			if (rev.id === this.selected?.id) row.addClass("is-active");
			row.createDiv({ text: new Date(rev.updated).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) });
			row.createDiv({ text: `${SOURCES[rev.source] ?? rev.source} · ${relativeTime(rev.updated)}`, cls: "quire-muted" });
			row.onclick = () => void this.select(rev);
		}
		const preview = layout.createDiv({ cls: "quire-history-preview" });
		if (!this.selected?.content && this.selected?.content !== "") {
			preview.createDiv({ text: "Choose a version to see it.", cls: "quire-muted" });
			return;
		}
		const bar = preview.createDiv({ cls: "quire-history-bar" });
		bar.createDiv({ text: SOURCES[this.selected.source] ?? this.selected.source, cls: "quire-muted" });
		const restore = bar.createEl("button", { text: "Restore this version", cls: "mod-cta" });
		restore.onclick = () => void this.restore();
		const body = preview.createDiv({ cls: "markdown-rendered quire-history-body" });
		await MarkdownRenderer.render(this.app, this.selected.content, body, this.plugin.paths.toVault(this.path), this.previewOwner);
	}

	private async select(rev: Revision): Promise<void> {
		try {
			this.selected = await this.plugin.client.revision(rev.id);
		} catch (err) {
			new Notice(problem(err));
			return;
		}
		await this.render();
	}

	private async restore(): Promise<void> {
		if (!this.selected) return;
		try {
			await this.plugin.client.restoreRevision(this.selected.id);
		} catch (err) {
			new Notice(`Couldn't restore: ${problem(err)}`);
			return;
		}
		new Notice("Restored. The version it replaced is still in the history.");
		this.close();
		this.plugin.syncNow();
	}

	override onClose(): void {
		this.previewOwner.unload();
		this.contentEl.empty();
	}
}

/** Quire's trash: deleted pages, spaces and files, restorable for a while. */
export class TrashModal extends Modal {
	constructor(
		app: App,
		private readonly plugin: QuirePlugin,
	) {
		super(app);
	}

	override async onOpen(): Promise<void> {
		this.setTitle("Trash");
		await this.render();
	}

	private async render(): Promise<void> {
		const { contentEl } = this;
		contentEl.empty();
		let items: TrashItem[];
		let days: number;
		try {
			({ items, retentionDays: days } = await this.plugin.client.trash());
		} catch (err) {
			contentEl.createDiv({ text: problem(err), cls: "quire-muted" });
			return;
		}
		contentEl.createEl("p", {
			text: `Deleted pages, spaces and files stay here for ${days} days. Emptying the trash is done in Quire.`,
			cls: "quire-muted",
		});
		if (!items.length) {
			contentEl.createDiv({ text: "The trash is empty." });
			return;
		}
		const icons: Record<string, string> = { page: "file-text", space: "folder", attachment: "paperclip" };
		for (const item of items.sort((a, b) => b.deletedAt - a.deletedAt)) {
			const extra = item.pages > 1 ? ` · ${item.pages} pages` : "";
			const setting = new Setting(contentEl)
				.setName(item.path)
				.setDesc(`${item.kind[0].toUpperCase()}${item.kind.slice(1)} deleted ${relativeTime(item.deletedAt)}${extra}`)
				.addButton((b) =>
					b.setButtonText("Restore").onClick(async () => {
						try {
							await this.plugin.client.restoreTrash(item.id);
							new Notice(`Restored ${item.path}.`);
							this.plugin.syncNow();
							await this.render();
						} catch (err) {
							new Notice(`Couldn't restore: ${problem(err)}`);
						}
					}),
				);
			setIcon(setting.nameEl.createSpan({ cls: "quire-icon quire-inline-icon" }), icons[item.kind] ?? "file");
			setting.nameEl.prepend(setting.nameEl.lastChild as Node);
		}
	}

	override onClose(): void {
		this.contentEl.empty();
	}
}

/** Publishes a page read-only at a link, copies it, or stops sharing. */
export class ShareModal extends Modal {
	constructor(
		app: App,
		private readonly plugin: QuirePlugin,
		private readonly path: string,
	) {
		super(app);
	}

	override async onOpen(): Promise<void> {
		this.setTitle(`Share "${titleOf(this.path)}"`);
		await this.render();
	}

	private async render(): Promise<void> {
		const { contentEl } = this;
		contentEl.empty();
		let token: string | null;
		try {
			token = (await this.plugin.client.shares(this.path))[0]?.token ?? null;
		} catch (err) {
			contentEl.createDiv({ text: problem(err), cls: "quire-muted" });
			return;
		}
		contentEl.createEl("p", {
			text: "Anyone with the link can read this page and the pictures and files it shows, but nothing else in Quire. Links to other pages show as plain text.",
			cls: "quire-muted",
		});
		if (!token) {
			new Setting(contentEl).addButton((b) =>
				b
					.setButtonText("Publish to the web")
					.setCta()
					.onClick(async () => {
						try {
							const share = await this.plugin.client.createShare(this.path);
							await navigator.clipboard.writeText(this.plugin.client.shareUrl(share.token));
							new Notice("Published. Link copied.");
						} catch (err) {
							new Notice(`Couldn't share: ${problem(err)}`);
						}
						await this.render();
					}),
			);
			return;
		}
		const url = this.plugin.client.shareUrl(token);
		new Setting(contentEl)
			.setName("Link")
			.addText((t) => {
				t.setValue(url);
				t.inputEl.readOnly = true;
				t.inputEl.style.width = "100%";
			})
			.addButton((b) =>
				b.setButtonText("Copy").onClick(async () => {
					await navigator.clipboard.writeText(url);
					new Notice("Link copied.");
				}),
			);
		new Setting(contentEl).addButton((b) =>
			b
				.setButtonText("Stop sharing")
				.setWarning()
				.onClick(async () => {
					try {
						await this.plugin.client.deleteShare(token);
						new Notice("The link no longer works.");
					} catch (err) {
						new Notice(`Couldn't stop sharing: ${problem(err)}`);
					}
					await this.render();
				}),
		);
	}

	override onClose(): void {
		this.contentEl.empty();
	}
}


/** Edits a space's description, colour and icon. */
export class SpaceSettingsModal extends Modal {
	private description: string;
	private color: string;
	private icon: string;

	constructor(
		app: App,
		private readonly plugin: QuirePlugin,
		private readonly space: Space,
	) {
		super(app);
		this.description = space.description;
		this.color = space.color;
		this.icon = space.icon ?? "";
	}

	override onOpen(): void {
		this.setTitle(`${this.space.name} settings`);
		const { contentEl } = this;

		const preview = contentEl.createDiv({ cls: "quire-space-preview" });
		const drawPreview = () => {
			preview.empty();
			const avatar = preview.createDiv({ cls: "quire-avatar" });
			avatar.style.backgroundColor = this.color;
			avatar.style.width = avatar.style.height = "40px";
			if (this.icon) setIcon(avatar, this.icon);
			if (!avatar.querySelector("svg")) avatar.setText(this.space.name.slice(0, 2).toUpperCase());
			preview.createDiv({ text: this.space.name, cls: "quire-space-name" });
		};
		drawPreview();

		new Setting(contentEl).setName("Description").addTextArea((t) =>
			t.setValue(this.description).onChange((v) => {
				this.description = v;
			}),
		);

		const colour = new Setting(contentEl).setName("Colour");
		const swatches = colour.controlEl.createDiv({ cls: "quire-swatches" });
		for (const c of SPACE_COLOURS) {
			const s = swatches.createDiv({ cls: "quire-swatch" });
			s.style.backgroundColor = c;
			s.onclick = () => {
				this.color = c;
				picker.setValue(c);
				drawPreview();
			};
		}
		let picker!: { setValue: (v: string) => unknown };
		colour.addColorPicker((p) => {
			picker = p;
			p.setValue(this.color).onChange((v) => {
				this.color = v;
				drawPreview();
			});
		});

		new Setting(contentEl)
			.setName("Icon")
			.setDesc("A Lucide icon name, such as book-open, briefcase or server. Leave empty to show initials. Browse them at lucide.dev/icons.")
			.addText((t) =>
				t
					.setPlaceholder("book-open")
					.setValue(this.icon)
					.onChange((v) => {
						this.icon = v.trim().toLowerCase();
						drawPreview();
					}),
			);

		new Setting(contentEl).addButton((b) =>
			b
				.setButtonText("Save")
				.setCta()
				.onClick(async () => {
					try {
						await this.plugin.backend.updateSpace(this.space.name, { description: this.description, color: this.color, icon: this.icon });
						await this.plugin.refreshSpaces();
						this.close();
					} catch (err) {
						new Notice(`Couldn't save: ${problem(err)}`);
					}
				}),
		);
	}

	override onClose(): void {
		this.contentEl.empty();
	}
}
