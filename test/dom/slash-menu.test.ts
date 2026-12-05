// The "/" block menu: when it opens, and what each block writes.

import { describe, expect, it } from "vitest";
import { QuireSlashMenu } from "../../src/editor/slash-menu";

/** A minimal editor over a string, enough for the menu. */
function fakeEditor(text: string) {
	let doc = text;
	let cursor = { line: 0, ch: 0 };
	const lines = () => doc.split("\n");
	const posToOffset = (p: { line: number; ch: number }) => lines().slice(0, p.line).reduce((n, l) => n + l.length + 1, 0) + p.ch;
	const offsetToPos = (o: number) => {
		let line = 0;
		for (const l of lines()) {
			if (o <= l.length) return { line, ch: o };
			o -= l.length + 1;
			line++;
		}
		return { line, ch: 0 };
	};
	return {
		getLine: (n: number) => lines()[n],
		lineCount: () => lines().length,
		getValue: () => doc,
		posToOffset,
		offsetToPos,
		replaceRange: (t: string, from: { line: number; ch: number }, to = from) => {
			doc = doc.slice(0, posToOffset(from)) + t + doc.slice(posToOffset(to));
		},
		setCursor: (p: { line: number; ch: number }) => (cursor = p),
		getCursor: () => cursor,
		focus: () => {},
		get text() {
			return doc;
		},
		get cursor() {
			return cursor;
		},
	};
}

const plugin = { app: {}, settings: { slashMenu: true } };
const file = { path: "Work/Notes.md" };

function trigger(line: string, before = "") {
	const editor = fakeEditor(before + line);
	const menu = new QuireSlashMenu(plugin as never);
	const lineNo = before.split("\n").length - 1;
	return { menu, editor, info: menu.onTrigger({ line: lineNo, ch: line.length }, editor as never, file as never) };
}

describe("slash menu", () => {
	it("opens after / at the start of a line or after a space, with what follows as the search", () => {
		expect(trigger("/").info?.query).toBe("");
		expect(trigger("/head").info?.query).toBe("head");
		expect(trigger("Some text /todo").info?.query).toBe("todo");
		expect(trigger("  - /h2").info?.query).toBe("h2");
	});

	it("stays closed inside a path, after '/ ', and in code blocks", () => {
		expect(trigger("a/b").info).toBeNull();
		expect(trigger("see /usr/bin").info).toBeNull();
		expect(trigger("1 / 2").info).toBeNull();
		expect(trigger("/head", "```\n").info).toBeNull();
	});

	it("finds blocks by name or keyword", () => {
		const { menu } = trigger("/");
		const titles = (q: string) => menu.getSuggestions({ query: q } as never).map((b) => b.title);
		expect(titles("h2")).toContain("Heading 2");
		expect(titles("todo")).toContain("To-do list");
		expect(titles("youtube")).toEqual(["Embed"]);
		expect(titles("").length).toBeGreaterThan(30);
	});

	it("replaces /query with the block's Markdown and puts the cursor inside it", () => {
		const { menu, editor, info } = trigger("/tog");
		menu.context = { editor: editor as never, file: file as never, query: info!.query, start: info!.start, end: info!.end };
		const toggle = menu.getSuggestions({ query: "tog" } as never).find((b) => b.title === "Toggle")!;
		menu.selectSuggestion(toggle);
		expect(editor.text).toBe("<details>\n<summary>Toggle</summary>\n\n\n</details>");
		expect(editor.cursor).toEqual({ line: 1, ch: "<summary>".length });

		const t2 = trigger("Intro /h2");
		t2.menu.context = { editor: t2.editor as never, file: file as never, query: t2.info!.query, start: t2.info!.start, end: t2.info!.end };
		t2.menu.selectSuggestion(t2.menu.getSuggestions({ query: "h2" } as never).find((b) => b.title === "Heading 2")!);
		expect(t2.editor.text).toBe("Intro\n## ");
		expect(t2.editor.cursor).toEqual({ line: 1, ch: 3 });

		// Inline blocks stay in the sentence.
		const t3 = trigger("Due /formula");
		t3.menu.context = { editor: t3.editor as never, file: file as never, query: t3.info!.query, start: t3.info!.start, end: t3.info!.end };
		t3.menu.selectSuggestion(t3.menu.getSuggestions({ query: "formula" } as never).find((b) => b.title === "Formula")!);
		expect(t3.editor.text).toBe("Due {{  }}");
		expect(t3.editor.cursor).toEqual({ line: 0, ch: "Due {{ ".length });
	});
});
