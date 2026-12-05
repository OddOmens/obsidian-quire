// Database pages: how a worked-out value reads as text, and the tab older
// versions of the plugin opened for a database.
//
// A database page now opens like any other page, in the block editor's view
// (src/editor/block-view.tsx), with Quire's own database below its text.
// Obsidian restores tabs from its saved workspace, so a tab saved with this
// view's type still comes back; it opens its page in the new view instead.

import { ItemView, normalizePath, TFile, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import type { FormulaValue } from "../api/types";
import type QuirePlugin from "../main";
import { titleOf } from "../paths";

export const DATABASE_VIEW = "quire-database";

/** Shows a worked-out formula value as text. */
export function formatValue(value: FormulaValue): string {
	if (value === null) return "";
	if (Array.isArray(value)) return value.map(formatValue).join(", ");
	if (typeof value === "boolean") return value ? "✓" : "";
	if (typeof value === "number") return Number.isInteger(value) ? String(value) : value.toLocaleString(undefined, { maximumFractionDigits: 6 });
	if (typeof value === "object" && "date" in value) return value.date;
	if (typeof value === "object" && "error" in value) return value.error;
	return String(value);
}

/** A tab saved by an older version of the plugin: it reopens its database page. */
export class QuireDatabaseView extends ItemView {
	private path = "";

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: QuirePlugin,
	) {
		super(leaf);
	}

	getViewType(): string {
		return DATABASE_VIEW;
	}

	getDisplayText(): string {
		return this.path ? titleOf(this.path) : "Database";
	}

	override getIcon(): string {
		return "table-2";
	}

	override async setState(state: { path?: string }, result: ViewStateResult): Promise<void> {
		this.path = state?.path ?? "";
		await super.setState(state, result);
		const file = this.path ? this.app.vault.getAbstractFileByPath(normalizePath(this.plugin.paths.toVault(this.path))) : null;
		if (!(file instanceof TFile)) {
			this.contentEl.setText("This database isn't in the vault any more.");
			return;
		}
		// After this call returns: Obsidian can't change a tab's view while it's still setting this one up.
		window.setTimeout(() => void this.plugin.openDatabaseIn(this.leaf, file));
	}

	override getState(): Record<string, unknown> {
		return { path: this.path };
	}
}
