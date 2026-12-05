// Dialogs: confirmations, signing in, naming things, settling conflicts and
// choosing where to move a page.

import { App, FuzzySuggestModal, Modal, Notice, Setting } from "obsidian";
import { QuireError, UnreachableError } from "../api/client";
import type QuirePlugin from "../main";
import { titleOf } from "../paths";
import type { Conflict } from "../sync/state";

/** A yes/no question. `onCancel` runs if it's closed any other way. */
export class ConfirmModal extends Modal {
	private confirmed = false;

	constructor(
		app: App,
		private readonly heading: string,
		private readonly body: string,
		private readonly confirmLabel: string,
		private readonly onConfirm: () => void | Promise<void>,
		private readonly onCancel?: () => void,
		private readonly cancelLabel = "Cancel",
	) {
		super(app);
	}

	override onOpen(): void {
		this.setTitle(this.heading);
		this.contentEl.createEl("p", { text: this.body, cls: "quire-modal-body" });
		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText(this.cancelLabel).onClick(() => this.close()))
			.addButton((b) =>
				b
					.setButtonText(this.confirmLabel)
					.setCta()
					.onClick(async () => {
						this.confirmed = true;
						this.close();
						await this.onConfirm();
					}),
			);
	}

	override onClose(): void {
		this.contentEl.empty();
		if (!this.confirmed) this.onCancel?.();
	}
}

/**
 * Asks how to delete a space: keep its pages by moving them to another
 * space (`keepTarget`) first, or delete the space with all its pages.
 * Keeping isn't offered for a space with no pages, or when `keepTarget` is
 * null (deleting the receiving space itself).
 */
export class DeleteSpaceModal extends Modal {
	constructor(
		app: App,
		private readonly space: string,
		private readonly pageCount: number,
		private readonly keepTarget: string | null,
		/** Whether the space is also deleted in Quire (syncing with a server). */
		private readonly synced: boolean,
		private readonly onChoose: (keepPages: boolean) => void | Promise<void>,
	) {
		super(app);
	}

	override onOpen(): void {
		const { space, pageCount, keepTarget, synced } = this;
		const canKeep = pageCount > 0 && keepTarget !== null;
		const pages = `${pageCount} page${pageCount === 1 ? "" : "s"}`;
		const trash = synced
			? "Whatever is deleted goes to the trash, in Obsidian and in Quire, where it can be restored."
			: "Whatever is deleted goes to Obsidian's trash (or your system's, as set under Files and links), where it can be restored.";
		this.setTitle(`Delete the space "${space}"?`);
		const lines = [pageCount === 0 ? `"${space}" has no pages.` : `"${space}" has ${pages}, counting sub-pages.`];
		if (canKeep) lines.push(`You can keep them: they move to "${keepTarget}", with their sub-pages and links, and only the space is deleted.`);
		lines.push(trash);
		for (const line of lines) this.contentEl.createEl("p", { text: line, cls: "quire-modal-body" });

		const choose = (keepPages: boolean) => async () => {
			this.close();
			await this.onChoose(keepPages);
		};
		const buttons = new Setting(this.contentEl).addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()));
		buttons.addButton((b) =>
			b
				.setButtonText(pageCount === 0 ? "Delete space" : `Delete space and ${pages}`)
				.setWarning()
				.onClick(choose(false)),
		);
		if (canKeep) buttons.addButton((b) => b.setButtonText(`Move pages to ${keepTarget}`).setCta().onClick(choose(true)));
	}

	override onClose(): void {
		this.contentEl.empty();
	}
}

/** Asks for one line of text, such as a page title. */
export class TextPromptModal extends Modal {
	constructor(
		app: App,
		private readonly heading: string,
		private readonly initial: string,
		private readonly submitLabel: string,
		private readonly onSubmit: (value: string) => void | Promise<void>,
	) {
		super(app);
	}

	override onOpen(): void {
		this.setTitle(this.heading);
		let value = this.initial;
		const submit = async () => {
			const v = value.trim();
			if (!v) return;
			this.close();
			await this.onSubmit(v);
		};
		new Setting(this.contentEl).addText((t) => {
			t.setValue(this.initial).onChange((v) => (value = v));
			t.inputEl.style.width = "100%";
			t.inputEl.addEventListener("keydown", (e) => {
				if (e.key === "Enter") {
					e.preventDefault();
					void submit();
				}
			});
			window.setTimeout(() => t.inputEl.select(), 0);
		});
		new Setting(this.contentEl).addButton((b) => b.setButtonText(this.submitLabel).setCta().onClick(submit));
	}

	override onClose(): void {
		this.contentEl.empty();
	}
}

/** Signs in with the Quire password, asking for a two-factor code when needed. */
export class SignInModal extends Modal {
	private password = "";
	private code = "";
	private needsCode = false;

	constructor(
		app: App,
		private readonly plugin: QuirePlugin,
		private readonly onDone: () => void,
	) {
		super(app);
	}

	override onOpen(): void {
		this.render();
	}

	private render(error = ""): void {
		const { contentEl } = this;
		contentEl.empty();
		this.setTitle("Sign in to Quire");
		contentEl.createEl("p", { text: this.plugin.settings.serverUrl, cls: "quire-muted" });

		new Setting(contentEl).setName("Password").addText((t) => {
			t.inputEl.type = "password";
			t.inputEl.autocomplete = "current-password";
			t.setValue(this.password).onChange((v) => (this.password = v));
			t.inputEl.addEventListener("keydown", (e) => e.key === "Enter" && void this.submit());
			if (!this.needsCode) window.setTimeout(() => t.inputEl.focus(), 0);
		});
		if (this.needsCode) {
			new Setting(contentEl)
				.setName("Two-factor code")
				.setDesc("From your authenticator app, or one of your recovery codes.")
				.addText((t) => {
					t.inputEl.autocomplete = "one-time-code";
					t.inputEl.inputMode = "numeric";
					t.setValue(this.code).onChange((v) => (this.code = v));
					t.inputEl.addEventListener("keydown", (e) => e.key === "Enter" && void this.submit());
					window.setTimeout(() => t.inputEl.focus(), 0);
				});
		}
		if (error) contentEl.createEl("p", { text: error, cls: "mod-warning" });
		new Setting(contentEl).addButton((b) => b.setButtonText("Sign in").setCta().onClick(() => this.submit()));
	}

	private async submit(): Promise<void> {
		try {
			await this.plugin.signIn(this.password, this.code);
		} catch (err) {
			if (err instanceof QuireError && err.body.twoFactor) {
				const wasAsking = this.needsCode;
				this.needsCode = true;
				this.render(wasAsking ? err.message : "");
				return;
			}
			const message = err instanceof QuireError || err instanceof UnreachableError ? err.message : String(err);
			this.render(message);
			return;
		}
		this.password = "";
		this.close();
		new Notice("Signed in to Quire. Syncing…");
		this.onDone();
	}

	override onClose(): void {
		this.password = "";
		this.code = "";
		this.contentEl.empty();
	}
}

/** Lists pages edited on both sides, with a way to settle each. */
export class ConflictsModal extends Modal {
	constructor(
		app: App,
		private readonly plugin: QuirePlugin,
	) {
		super(app);
	}

	override onOpen(): void {
		this.render();
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		const conflicts = Object.values(this.plugin.state.conflicts).sort((a, b) => a.path.localeCompare(b.path));
		this.setTitle(conflicts.length ? "Pages changed in both places" : "No conflicts");
		if (!conflicts.length) {
			contentEl.createEl("p", { text: "Everything is in sync." });
			return;
		}
		contentEl.createEl("p", {
			text: "These pages were changed in Obsidian and in Quire on the same lines. Until you choose, they're left as they are here and aren't synced.",
		});
		for (const c of conflicts) this.renderConflict(c);
	}

	private renderConflict(c: Conflict): void {
		const run = (fn: () => Promise<void>) => async () => {
			try {
				await fn();
				new Notice(`Settled "${titleOf(c.path)}".`);
			} catch (err) {
				new Notice(`Couldn't settle "${titleOf(c.path)}": ${err instanceof Error ? err.message : String(err)}`);
			}
			this.render();
			this.plugin.refreshViews();
		};
		new Setting(this.contentEl)
			.setName(titleOf(c.path))
			.setDesc(`${c.path}, ${new Date(c.at).toLocaleString()}`)
			.addButton((b) =>
				b
					.setButtonText("Open")
					.setTooltip("Open this device's version")
					.onClick(() => this.plugin.openQuirePath(c.path)),
			)
			.addButton((b) => b.setButtonText("Keep Obsidian's").setTooltip("Send this device's version to Quire").onClick(run(() => this.plugin.engine().keepLocal(c.path))))
			.addButton((b) => b.setButtonText("Keep Quire's").setTooltip("Replace this device's version with Quire's").onClick(run(() => this.plugin.engine().keepRemote(c.path))))
			.addButton((b) =>
				b
					.setButtonText("Merge by hand")
					.setTooltip("Put both versions in the page with <<<<<<< markers; tidy it up and it syncs as usual")
					.setCta()
					.onClick(
						run(async () => {
							await this.plugin.engine().markConflict(c.path);
							this.plugin.openQuirePath(c.path);
						}),
					),
			);
	}

	override onClose(): void {
		this.contentEl.empty();
	}
}

/** A place a page can be moved to: a space, or under another page. */
export interface MoveTarget {
	/** Quire path: a space name, or a page path without `.md`. */
	base: string;
	label: string;
}

export class MoveTargetModal extends FuzzySuggestModal<MoveTarget> {
	constructor(
		app: App,
		private readonly targets: MoveTarget[],
		private readonly onChoose: (target: MoveTarget) => void,
	) {
		super(app);
		this.setPlaceholder("Move to a space, or under a page…");
	}

	getItems(): MoveTarget[] {
		return this.targets;
	}

	getItemText(item: MoveTarget): string {
		return item.label;
	}

	onChooseItem(item: MoveTarget): void {
		this.onChoose(item);
	}
}
