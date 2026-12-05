// Every block in the "/" menu, typed in four places, must produce Markdown
// that means that block (checked with marked, the parser Quire uses) and
// leave the surrounding text as it was.

import { marked, type Token, type Tokens } from "marked";
import { describe, expect, it } from "vitest";
import { QuireSlashMenu } from "../../src/editor/slash-menu";

/** A minimal editor over a string. */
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
		getLine: (n: number) => lines()[n] ?? "",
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
	};
}

const menu = new QuireSlashMenu({ app: {}, settings: { slashMenu: true } } as never);
const blocks = menu.getSuggestions({ query: "" } as never).filter((b) => b.insert !== undefined);

/** Types the block's "/" into a page (before + "/x" + after on the cursor line) and picks it. */
function typeBlock(title: string, before: string, linePrefix: string, after = "") {
	const page = before + linePrefix + "/x" + after;
	const editor = fakeEditor(page);
	const line = before.split("\n").length - 1;
	const info = menu.onTrigger({ line, ch: (linePrefix + "/x").length }, editor as never, { path: "Work/P.md" } as never);
	expect(info, `"/" should open the menu after ${JSON.stringify(linePrefix)}`).not.toBeNull();
	menu.context = { editor: editor as never, file: {} as never, query: info!.query, start: info!.start, end: info!.end };
	menu.selectSuggestion(blocks.find((b) => b.title === title)!);
	// Type a word where the cursor ended up, as a person would next.
	editor.replaceRange("x", editor.getCursor());
	return editor.text;
}

const tokens = (md: string) => marked.lexer(md, { gfm: true }).filter((t) => t.type !== "space");

/** What each block must parse as. */
const expectations: Record<string, (t: Token) => boolean> = {
	"Heading 1": (t) => t.type === "heading" && (t as Tokens.Heading).depth === 1 && (t as Tokens.Heading).text === "x",
	"Heading 2": (t) => t.type === "heading" && (t as Tokens.Heading).depth === 2,
	"Heading 3": (t) => t.type === "heading" && (t as Tokens.Heading).depth === 3,
	"Heading 4": (t) => t.type === "heading" && (t as Tokens.Heading).depth === 4,
	Quote: (t) => t.type === "blockquote",
	Callout: (t) => t.type === "blockquote" && t.raw.includes("[!note]"),
	Tip: (t) => t.type === "blockquote" && t.raw.includes("[!tip]"),
	Warning: (t) => t.type === "blockquote" && t.raw.includes("[!warning]"),
	Danger: (t) => t.type === "blockquote" && t.raw.includes("[!danger]"),
	Divider: (t) => t.type === "hr",
	Table: (t) => t.type === "table" && (t as Tokens.Table).header.length === 3 && (t as Tokens.Table).header[0].text === "x" && (t as Tokens.Table).rows.length === 2,
	"Code block": (t) => t.type === "code",
	Diagram: (t) => t.type === "code" && (t as Tokens.Code).lang === "mermaid",
	"Bulleted list": (t) => t.type === "list" && !(t as Tokens.List).ordered,
	"Numbered list": (t) => t.type === "list" && (t as Tokens.List).ordered,
	"To-do list": (t) => t.type === "list" && (t as Tokens.List).items[0].task && (t as Tokens.List).items[0].text === "x",
	Toggle: (t) => t.type === "html" && t.raw.startsWith("<details>"),
	"Toggle heading 1": (t) => t.type === "html" && t.raw.includes("<summary><h1>"),
	"Toggle heading 2": (t) => t.type === "html" && t.raw.includes("<summary><h2>"),
	"Toggle heading 3": (t) => t.type === "html" && t.raw.includes("<summary><h3>"),
	"Table of contents": (t) => t.type === "paragraph" && t.raw.trim() === "[TOC]",
	// The cursor lands in each of these, so the typed "x" is inside.
	"Math equation": (t) => t.type === "paragraph" && t.raw.trim().startsWith("$$"),
	"Embed page": (t) => t.type === "paragraph" && t.raw.trim() === "![[x]]",
	"Linked database": (t) => t.type === "paragraph" && t.raw.trim() === "![[x]]",
};

/** Inline blocks: what they leave in the sentence. */
const inline: Record<string, string> = {
	Text: "Intro x",
	"Link to page": "Intro [[x]]",
	"Inline math": "Intro $x$",
	Formula: "Intro {{ x }}",
	Highlight: "Intro ==x==",
};

describe("every / block", () => {
	it("covers every block that inserts text", () => {
		const covered = new Set([...Object.keys(expectations), ...Object.keys(inline)]);
		expect(blocks.map((b) => b.title).filter((t) => !covered.has(t))).toEqual([]);
	});

	for (const [title, isBlock] of Object.entries(expectations)) {
		describe(title, () => {
			it("on an empty page", () => {
				const t = tokens(typeBlock(title, "", ""));
				expect(t.length).toBeGreaterThan(0);
				expect(isBlock(t[0]), JSON.stringify(t[0])).toBe(true);
			});

			it("under a paragraph, leaving the paragraph alone", () => {
				const t = tokens(typeBlock(title, "Intro\n", ""));
				expect(t[0], JSON.stringify(t)).toMatchObject({ type: "paragraph", text: "Intro" });
				expect(t.slice(1).some(isBlock), JSON.stringify(t)).toBe(true);
			});

			it("after text on the same line, moving to its own line", () => {
				const t = tokens(typeBlock(title, "", "Intro "));
				expect(t[0], JSON.stringify(t)).toMatchObject({ type: "paragraph", text: "Intro" });
				expect(t.slice(1).some(isBlock), JSON.stringify(t)).toBe(true);
			});

			it("above more text, without swallowing it", () => {
				const md = typeBlock(title, "", "", "\nOutro");
				const t = tokens(md);
				expect(t.some(isBlock), JSON.stringify(t)).toBe(true);
				expect(t[t.length - 1], md).toMatchObject({ type: "paragraph", text: "Outro" });
			});
		});
	}

	for (const [title, result] of Object.entries(inline)) {
		it(`${title} stays in the sentence`, () => {
			expect(typeBlock(title, "", "Intro ")).toBe(result);
		});
	}

	it("list blocks replace the bullet of the list item they're typed in", () => {
		expect(typeBlock("To-do list", "", "- ")).toBe("- [ ] x");
		expect(typeBlock("Numbered list", "", "  - ")).toBe("  1. x");
		expect(typeBlock("Bulleted list", "", "- [ ] ")).toBe("- x");
	});
});
