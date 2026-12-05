// A space's open to-dos, like Quire's Tasks view: every unchecked "- [ ]"
// item from the space's pages, grouped by page. Ticking one checks it off on
// its page. It reads the local files, so it works offline.

import { debounce, ItemView, TFile, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import type QuirePlugin from "../main";
import { titleOf } from "../paths";

export const TASKS_VIEW = "quire-tasks";

interface OpenTask {
	file: TFile;
	/** 0-based line in the file. */
	line: number;
	text: string;
	/** A due date written as @YYYY-MM-DD on the line, if any. */
	due: string | null;
}

const TASK_LINE = /^(\s*(?:[-*+]|\d+[.)])\s+)\[ \]\s?(.*)$/;
const DUE_DATE = /(?:^|\s)@(\d{4}-\d{2}-\d{2})\b/;

export class QuireTasksView extends ItemView {
	private space = "";

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: QuirePlugin,
	) {
		super(leaf);
	}

	getViewType(): string {
		return TASKS_VIEW;
	}

	getDisplayText(): string {
		return this.space ? `Tasks: ${this.space}` : "Tasks";
	}

	override getIcon(): string {
		return "list-todo";
	}

	override async setState(state: { space?: string }, result: ViewStateResult): Promise<void> {
		this.space = state?.space ?? "";
		await super.setState(state, result);
		await this.render();
	}

	override getState(): Record<string, unknown> {
		return { space: this.space };
	}

	override async onOpen(): Promise<void> {
		// Re-read when pages change, so ticks made elsewhere show up.
		// Indexing finishes often during a sync; redraw at most every couple of seconds.
		const renderSoon = debounce(() => void this.render(), 2000, false);
		this.registerEvent(this.app.metadataCache.on("resolved", renderSoon));
		await this.render();
	}

	private async collect(): Promise<OpenTask[]> {
		const tasks: OpenTask[] = [];
		for (const file of this.app.vault.getMarkdownFiles()) {
			const q = this.plugin.paths.toQuire(file.path);
			if (q === null || !q.startsWith(this.space + "/")) continue;
			const items = this.app.metadataCache.getFileCache(file)?.listItems?.filter((i) => i.task === " ");
			if (!items?.length) continue;
			const lines = (await this.app.vault.cachedRead(file)).split("\n");
			for (const item of items) {
				const line = item.position.start.line;
				const m = TASK_LINE.exec(lines[line] ?? "");
				if (!m) continue;
				tasks.push({ file, line, text: m[2], due: DUE_DATE.exec(m[2])?.[1] ?? null });
			}
		}
		return tasks;
	}

	async render(): Promise<void> {
		const root = this.contentEl;
		root.empty();
		root.addClass("quire-tasks");
		root.createEl("h4", { text: this.space ? `Open tasks in ${this.space}` : "Open tasks" });
		if (!this.space) return;

		const tasks = await this.collect();
		if (!tasks.length) {
			root.createEl("p", { text: "Nothing to do. 🎉", cls: "quire-muted" });
			return;
		}
		const byFile = new Map<TFile, OpenTask[]>();
		for (const t of tasks) byFile.set(t.file, [...(byFile.get(t.file) ?? []), t]);

		const today = new Date().toISOString().slice(0, 10);
		for (const [file, list] of byFile) {
			const group = root.createDiv({ cls: "quire-task-group" });
			const heading = group.createDiv({ cls: "quire-task-page", text: titleOf(file.path) });
			heading.onclick = () => this.app.workspace.getLeaf(false).openFile(file);
			for (const task of list) {
				const row = group.createDiv({ cls: "quire-task" });
				const box = row.createEl("input", { type: "checkbox" });
				box.onclick = () => void this.tick(task);
				const text = row.createSpan({ text: task.text, cls: "quire-task-text" });
				text.onclick = () => this.openAt(task);
				if (task.due) {
					const due = row.createSpan({ cls: "quire-date", text: task.due });
					if (task.due < today) due.addClass("is-overdue");
				}
			}
		}
	}

	/** Checks the item off on its page, if the line is still what we read. */
	private async tick(task: OpenTask): Promise<void> {
		await this.app.vault.process(task.file, (content) => {
			const lines = content.split("\n");
			const m = TASK_LINE.exec(lines[task.line] ?? "");
			if (m && m[2] === task.text) lines[task.line] = lines[task.line].replace("[ ]", "[x]");
			return lines.join("\n");
		});
		this.plugin.scheduleSync();
		await this.render();
	}

	private async openAt(task: OpenTask): Promise<void> {
		const leaf = this.app.workspace.getLeaf(false);
		await leaf.openFile(task.file, { eState: { line: task.line } });
	}
}
