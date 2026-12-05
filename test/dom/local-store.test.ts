// @vitest-environment jsdom
// The sync engine's view of the vault: reading a page saves an open
// editor's unsaved typing first, so sync never overwrites it.

import { describe, expect, it } from "vitest";
import { TextFileView, TFile } from "obsidian";
import { ObsidianLocalStore, OwnWrites } from "../../src/obsidian-local";
import { PathMap } from "../../src/paths";

/** An editor showing `file`, holding typing that hasn't been saved yet. */
class EditorWithTyping extends TextFileView {
	constructor(
		file: TFile,
		private readonly unsaved: string,
		private readonly writeToDisk: (text: string) => void,
	) {
		super({} as never);
		this.file = file as never;
	}
	override async save(): Promise<void> {
		this.writeToDisk(this.unsaved);
	}
	getViewData(): string {
		return this.unsaved;
	}
	setViewData(): void {}
	clear(): void {}
	getViewType(): string {
		return "test-editor";
	}
}

function vaultWith(file: TFile, initial: string, views: TextFileView[]) {
	let disk = initial;
	const app = {
		vault: {
			getAbstractFileByPath: (p: string) => (p === file.path ? file : null),
			read: async () => disk,
		},
		workspace: { iterateAllLeaves: (fn: (leaf: { view: unknown }) => void) => views.forEach((view) => fn({ view })) },
	};
	return { store: new ObsidianLocalStore(app as never, new PathMap(""), new OwnWrites()), write: (text: string) => (disk = text) };
}

describe("reading a page for sync", () => {
	it("saves the open editor's unsaved typing before reading", async () => {
		const file = Object.assign(new TFile(), { path: "Work/Plan.md", name: "Plan.md" });
		const views: TextFileView[] = [];
		const { store, write } = vaultWith(file, "saved\n", views);
		views.push(new EditorWithTyping(file, "saved\nand typed\n", write));
		expect(await store.readText("Work/Plan.md")).toBe("saved\nand typed\n");
	});

	it("leaves editors of other pages alone", async () => {
		const file = Object.assign(new TFile(), { path: "Work/Plan.md", name: "Plan.md" });
		const other = Object.assign(new TFile(), { path: "Work/Other.md", name: "Other.md" });
		const views: TextFileView[] = [];
		const { store, write } = vaultWith(file, "saved\n", views);
		views.push(new EditorWithTyping(other, "not this page\n", write));
		expect(await store.readText("Work/Plan.md")).toBe("saved\n");
	});
});
