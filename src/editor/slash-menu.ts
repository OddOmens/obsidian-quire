// Quire's "/" block menu in Obsidian's editor. Type "/" at the start of a
// line or after a space, then a few letters, to pick a block: headings,
// lists, to-dos, toggles, callouts, tables, code, media, bookmarks, embeds,
// a sub-page, a date, a formula and so on. Each block is written as the same
// Markdown Quire writes for it, so it shows the same way in Quire.

import {
	Editor,
	EditorSuggest,
	normalizePath,
	Notice,
	setIcon,
	TFile,
	type EditorPosition,
	type EditorSuggestContext,
	type EditorSuggestTriggerInfo,
} from "obsidian";
import type QuirePlugin from "../main";
import { ATTACHMENTS_DIR, isSyncablePage, quireAttachmentName, stripMd } from "../paths";
import { TextPromptModal } from "../ui/modals";

/** What a block does when picked: replace the "/query" with text, or run something. */
interface Block {
	group: string;
	title: string;
	description: string;
	icon: string;
	keywords: string[];
	/** Where the block goes; see Placement. */
	kind: Placement;
	/** Text to put in place of the "/query"; CARET marks where the cursor goes. */
	insert?: string;
	/** For blocks that need more than text (a file, a URL, a new page). */
	run?: (ctx: BlockContext) => void | Promise<void>;
}

interface BlockContext {
	plugin: QuirePlugin;
	editor: Editor;
	file: TFile;
	/** Puts text where the "/query" was (placed as the block's kind says), with the cursor at CARET or the end. */
	insert: (text: string) => void;
}

/**
 * How a block sits in the page:
 *   inline      in the sentence where "/" was typed
 *   line        on a line of its own (headings, quotes, code)
 *   standalone  with a blank line before (and after, if text follows), as
 *               Markdown needs for dividers, tables, toggles, pictures and
 *               other blocks that would otherwise join the paragraph above
 *   list        a list item; in a list item it replaces the bullet
 */
export type Placement = "inline" | "line" | "standalone" | "list";

/** Marks where the cursor goes in a block's text. Not "|": tables are made of it. */
export const CARET = "‸";

/** Today as YYYY-MM-DD in local time. */
function today(): string {
	const d = new Date();
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Asks for a file, copies it into attachments/ under a Quire-safe name, and links it. */
function pickFile(accept: string, embed: boolean) {
	return ({ plugin, insert }: BlockContext) => {
		const input = createEl("input", { type: "file" });
		input.accept = accept;
		input.onchange = async () => {
			const chosen = input.files?.[0];
			if (!chosen) return;
			const folder = plugin.paths.toVault(ATTACHMENTS_DIR);
			if (!plugin.app.vault.getAbstractFileByPath(folder)) await plugin.app.vault.createFolder(folder);
			// Like Quire, a taken name gets a number rather than replacing the file.
			const name = quireAttachmentName(chosen.name);
			const dot = name.lastIndexOf(".");
			const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
			let path = `${ATTACHMENTS_DIR}/${name}`;
			for (let n = 2; plugin.app.vault.getAbstractFileByPath(normalizePath(plugin.paths.toVault(path))); n++) path = `${ATTACHMENTS_DIR}/${stem}-${n}${ext}`;
			await plugin.app.vault.createBinary(normalizePath(plugin.paths.toVault(path)), await chosen.arrayBuffer());
			const label = stem;
			insert(embed ? `![${label}](${path})` : `[${label}](${path})`);
		};
		input.click();
	};
}

/** Asks for a web address, then writes a bookmark or embed link Quire understands. */
function askUrl(kind: "bookmark" | "embed") {
	return ({ plugin, insert }: BlockContext) => {
		new TextPromptModal(plugin.app, kind === "bookmark" ? "Bookmark a web page" : "Embed from another site", "https://", "Add", async (url) => {
			let title = url;
			if (kind === "bookmark" && plugin.isSignedIn()) {
				try {
					title = (await plugin.client.linkPreview(url)).title || url;
				} catch {
					// Offline: the address stands in for the title.
				}
			}
			insert(`[${title.replace(/[[\]]/g, "")}](${url} "${kind}")`);
		}).open();
	};
}

const BLOCKS: Block[] = [
	{ group: "Basic blocks", title: "Text", kind: "inline", description: "Plain paragraph", icon: "pilcrow", keywords: ["paragraph", "p"], insert: "‸" },
	{ group: "Basic blocks", title: "Heading 1", kind: "line", description: "Large section heading", icon: "heading-1", keywords: ["h1", "title"], insert: "# ‸" },
	{ group: "Basic blocks", title: "Heading 2", kind: "line", description: "Medium section heading", icon: "heading-2", keywords: ["h2", "subtitle"], insert: "## ‸" },
	{ group: "Basic blocks", title: "Heading 3", kind: "line", description: "Small section heading", icon: "heading-3", keywords: ["h3"], insert: "### ‸" },
	{ group: "Basic blocks", title: "Heading 4", kind: "line", description: "Smallest section heading", icon: "heading-4", keywords: ["h4"], insert: "#### ‸" },
	{
		group: "Basic blocks",
		title: "Page", kind: "inline",
		description: "A sub-page of this page, linked here",
		icon: "file-plus-2",
		keywords: ["subpage", "sub-page", "child", "new", "nested"],
		run: ({ plugin, file, insert }) => {
			const q = plugin.paths.toQuire(file.path);
			if (!q || !isSyncablePage(q)) {
				new Notice("Sub-pages can only be made on pages in a Quire space.");
				return;
			}
			new TextPromptModal(plugin.app, "New sub-page", "Untitled", "Create", async (title) => {
				const parent = stripMd(q);
				const base = plugin.pages.freePath(parent, title);
				await plugin.pages.ensureFolder(parent);
				await plugin.app.vault.create(normalizePath(plugin.paths.toVault(base + ".md")), "");
				insert(`[[${base.split("/").pop()}]]`);
			}).open();
		},
	},
	{ group: "Basic blocks", title: "Quote", kind: "line", description: "Capture a quotation", icon: "quote", keywords: ["blockquote", "citation"], insert: "> ‸" },
	{ group: "Basic blocks", title: "Callout", kind: "line", description: "Make a note stand out", icon: "info", keywords: ["note", "info", "alert"], insert: "> [!note]\n> ‸" },
	{ group: "Basic blocks", title: "Tip", kind: "line", description: "A helpful callout", icon: "lightbulb", keywords: ["callout", "hint", "success"], insert: "> [!tip]\n> ‸" },
	{ group: "Basic blocks", title: "Warning", kind: "line", description: "A cautionary callout", icon: "alert-triangle", keywords: ["callout", "caution", "question"], insert: "> [!warning]\n> ‸" },
	{ group: "Basic blocks", title: "Danger", kind: "line", description: "A callout for serious risks", icon: "octagon-alert", keywords: ["callout", "error", "important"], insert: "> [!danger]\n> ‸" },
	{ group: "Basic blocks", title: "Divider", kind: "standalone", description: "A horizontal line", icon: "minus", keywords: ["hr", "line", "separator"], insert: "---\n‸" },
	{
		group: "Basic blocks",
		title: "Table", kind: "standalone",
		description: "Rows and columns",
		icon: "table",
		keywords: ["grid", "table"],
		insert: "| ‸ |  |  |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |",
	},
	{ group: "Basic blocks", title: "Code block", kind: "line", description: "Code with syntax highlighting", icon: "code-2", keywords: ["code", "pre", "snippet"], insert: "```\n‸\n```" },

	{ group: "Lists", title: "Bulleted list", kind: "list", description: "A simple list", icon: "list", keywords: ["ul", "bullet", "unordered"], insert: "- ‸" },
	{ group: "Lists", title: "Numbered list", kind: "list", description: "A list with numbers", icon: "list-ordered", keywords: ["ol", "ordered", "number"], insert: "1. ‸" },
	{ group: "Lists", title: "To-do list", kind: "list", description: "Track tasks with checkboxes", icon: "check-square", keywords: ["todo", "task", "checkbox", "check"], insert: "- [ ] ‸" },
	{
		group: "Lists",
		title: "Toggle", kind: "standalone",
		description: "Hide details until clicked",
		icon: "chevron-right",
		keywords: ["collapse", "details", "expand", "fold", "accordion"],
		insert: "<details>\n<summary>‸Toggle</summary>\n\n\n</details>",
	},
	...[1, 2, 3].map(
		(level): Block => ({
			group: "Lists",
			title: `Toggle heading ${level}`,
			kind: "standalone",
			description: `A heading ${level} that folds what's under it`,
			icon: `heading-${level}`,
			keywords: ["collapse", "fold", "toggle", `h${level}`, "heading"],
			insert: `<details>\n<summary><h${level}>‸Heading</h${level}></summary>\n\n\n</details>`,
		}),
	),

	{ group: "Media", title: "Image", kind: "standalone", description: "Upload a picture", icon: "image", keywords: ["photo", "picture", "upload"], run: pickFile("image/*", true) },
	{ group: "Media", title: "Video", kind: "standalone", description: "Upload a video to play inline", icon: "video", keywords: ["movie", "clip", "mp4"], run: pickFile("video/mp4,video/webm,video/quicktime", true) },
	{ group: "Media", title: "Audio", kind: "standalone", description: "Upload a recording to play inline", icon: "music", keywords: ["sound", "music", "mp3", "recording", "voice"], run: pickFile("audio/*", true) },
	{ group: "Media", title: "File", kind: "inline", description: "Attach any file, such as a PDF", icon: "paperclip", keywords: ["attachment", "pdf", "upload", "document"], run: pickFile("", false) },
	{ group: "Media", title: "PDF", kind: "standalone", description: "Upload a PDF and show its pages", icon: "file-search", keywords: ["pdf", "document", "preview", "paper", "upload"], run: pickFile("application/pdf,.pdf", true) },
	{ group: "Media", title: "Bookmark", kind: "standalone", description: "A card for a web link, with its title and picture", icon: "bookmark", keywords: ["link", "url", "web", "site", "card", "preview"], run: askUrl("bookmark") },

	{
		group: "Embeds",
		title: "Embed", kind: "standalone",
		description: "A video, song, design or doc from another site",
		icon: "monitor-play",
		keywords: ["youtube", "vimeo", "loom", "video", "spotify", "soundcloud", "music", "figma", "codepen", "google", "docs", "sheets", "slides", "maps", "miro", "airtable", "iframe", "player"],
		run: askUrl("embed"),
	},
	{ group: "Embeds", title: "Embed page", kind: "standalone", description: "Show another page here, kept in step", icon: "file-symlink", keywords: ["synced", "sync", "transclude", "include", "mirror"], insert: "![[‸]]" },
	{ group: "Embeds", title: "Linked database", kind: "standalone", description: "Show a database you already have", icon: "table-2", keywords: ["database", "linked", "view", "existing"], insert: "![[‸]]" },

	{ group: "Advanced", title: "Table of contents", kind: "standalone", description: "The page's headings, as links", icon: "list-tree", keywords: ["toc", "outline", "contents", "headings"], insert: "[TOC]\n\n‸" },
	{ group: "Advanced", title: "Math equation", kind: "standalone", description: "A LaTeX formula on its own line", icon: "sigma", keywords: ["latex", "katex", "formula", "tex", "equation"], insert: "$$\n‸\n$$" },
	{
		group: "Advanced",
		title: "Diagram", kind: "line",
		description: "A Mermaid flowchart or sequence diagram",
		icon: "workflow",
		keywords: ["mermaid", "flowchart", "chart", "graph", "sequence"],
		insert: "```mermaid\nflowchart TD\n  A[Start] --> B[‸End]\n```",
	},

	{ group: "Inline", title: "Link to page", kind: "inline", description: "Mention another page", icon: "file-text", keywords: ["link", "page", "mention", "wiki"], insert: "[[‸]]" },
	{ group: "Inline", title: "Date", kind: "inline", description: "Today's date, as Quire writes it", icon: "calendar-days", keywords: ["today", "day", "calendar", "due", "when"], run: ({ insert }) => insert(`@${today()} ‸`) },
	{ group: "Inline", title: "Inline math", kind: "inline", description: "A formula inside a sentence ($…$)", icon: "sigma", keywords: ["latex", "katex", "formula", "inline"], insert: "$‸$" },
	{ group: "Inline", title: "Formula", kind: "inline", description: "A live value from your databases ({{ … }})", icon: "square-function", keywords: ["sum", "total", "calculate", "database", "sheet", "count"], insert: "{{ ‸ }}" },
	{ group: "Inline", title: "Highlight", kind: "inline", description: "Mark text in yellow (==…==)", icon: "highlighter", keywords: ["mark", "colour", "color", "background"], insert: "==‸==" },
];

/** Whether a block matches what's been typed after "/". */
function matches(block: Block, query: string): boolean {
	const q = query.toLowerCase().trim();
	if (!q) return true;
	return block.title.toLowerCase().includes(q) || block.keywords.some((k) => k.startsWith(q)) || block.group.toLowerCase().startsWith(q);
}

export class QuireSlashMenu extends EditorSuggest<Block> {
	constructor(private readonly plugin: QuirePlugin) {
		super(plugin.app);
		this.limit = 60;
	}

	/** Opens after "/" at the start of a line (after any indent or list marker) or after a space. */
	onTrigger(cursor: EditorPosition, editor: Editor, file: TFile | null): EditorSuggestTriggerInfo | null {
		if (!this.plugin.settings.slashMenu || !file) return null;
		const before = editor.getLine(cursor.line).slice(0, cursor.ch);
		const m = /(^|\s)\/([\w -]{0,30})$/.exec(before);
		if (!m) return null;
		// Not inside a code block, where "/" is just a character.
		const inCode = editor
			.getValue()
			.split("\n")
			.slice(0, cursor.line)
			.filter((l) => /^\s*(```|~~~)/.test(l)).length % 2 === 1;
		if (inCode) return null;
		const query = m[2];
		// A space right after "/" means the person is writing a path or a fraction.
		if (query.startsWith(" ")) return null;
		return { start: { line: cursor.line, ch: cursor.ch - query.length - 1 }, end: cursor, query };
	}

	getSuggestions(context: EditorSuggestContext): Block[] {
		return BLOCKS.filter((b) => matches(b, context.query));
	}

	renderSuggestion(block: Block, el: HTMLElement): void {
		el.addClass("quire-slash-item");
		const shown = this.context ? BLOCKS.filter((b) => matches(b, this.context!.query)) : BLOCKS;
		const position = shown.indexOf(block);
		// A group label above the first block of each group, as Quire shows them.
		if (position === 0 || (position > 0 && shown[position - 1].group !== block.group)) {
			el.createDiv({ text: block.group, cls: "quire-slash-group" });
		}
		const row = el.createDiv({ cls: "quire-slash-row" });
		setIcon(row.createDiv({ cls: "quire-slash-icon" }), block.icon);
		const text = row.createDiv();
		text.createDiv({ text: block.title, cls: "quire-slash-title" });
		text.createDiv({ text: block.description, cls: "quire-slash-desc" });
	}

	selectSuggestion(block: Block): void {
		const context = this.context;
		if (!context) return;
		const { editor, start, end, file } = context;
		if (block.insert !== undefined) {
			placeBlock(editor, start, end, block.insert, block.kind);
			return;
		}
		// Blocks that ask for something first: clear the "/query" now, add their text when ready.
		editor.replaceRange("", start, end);
		void block.run?.({ plugin: this.plugin, editor, file, insert: (text) => placeBlock(editor, start, start, text, block.kind) });
	}
}

/** A line that's only a list marker, like "- ", "1. " or "- [ ] ", with any indent. */
const LIST_MARKER = /^\s*(?:[-*+]|\d+[.)])(?:\s+\[[ xX]\])?\s*$/;

/**
 * Replaces the "/query" (from..to on one line) with a block's text, placed as
 * its kind needs so the Markdown means what the block is, then puts the
 * cursor at CARET (or after the text).
 */
export function placeBlock(editor: Editor, from: EditorPosition, to: EditorPosition, text: string, kind: Placement): void {
	const line = editor.getLine(from.line);
	const before = line.slice(0, from.ch);
	const after = line.slice(to.ch);
	let start = from;
	let prefix = "";
	let suffix = "";

	if (kind !== "inline") {
		if (LIST_MARKER.test(before)) {
			// In a list item: a list block replaces the bullet; others go inside the item.
			if (kind === "list") start = { line: from.line, ch: (/^\s*/.exec(before) ?? [""])[0].length };
		} else if (before.trim() !== "") {
			// Text before the "/": the block starts a line (or a paragraph) of its own.
			start = { line: from.line, ch: before.replace(/\s+$/, "").length };
			prefix = kind === "standalone" ? "\n\n" : "\n";
		} else if (kind === "standalone" && from.line > 0 && editor.getLine(from.line - 1).trim() !== "") {
			prefix = "\n";
		}
		const next = from.line + 1 < editor.lineCount() ? editor.getLine(from.line + 1) : "";
		if (kind === "standalone") {
			if (after.trim() !== "") suffix = "\n\n";
			else if (next.trim() !== "") suffix = "\n";
		} else if ((kind === "list" || text.startsWith(">")) && next.trim() !== "" && !LIST_MARKER.test(next.replace(/^(\s*(?:[-*+]|\d+[.)])\s).*$/, "$1"))) {
			// Text right under a list item, quote or callout would join it; keep it a paragraph of its own.
			suffix = "\n";
		}
	}

	const caret = text.indexOf(CARET);
	const clean = prefix + text.replace(CARET, "") + suffix;
	editor.replaceRange(clean, start, to);
	const offset = editor.posToOffset(start) + prefix.length + (caret >= 0 ? caret : text.length);
	editor.setCursor(editor.offsetToPos(offset));
	editor.focus();
}
