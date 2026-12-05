// Quire's toggles in Obsidian's reading view.
//
// Quire writes a toggle as HTML around Markdown, with blank lines so the
// content is Markdown too:
//
//   <details>
//   <summary>Title</summary>      (or <summary><h2>Title</h2></summary>)
//
//   Content, any Markdown, even other toggles
//
//   </details>
//
// Obsidian renders each block of a page separately, so it shows an empty
// toggle followed by the content, always visible. Here, the block that opens
// a toggle is redrawn as the whole toggle (content inside, folded), and the
// blocks that were its content and its closing tag are hidden. Each block
// decides from the page's text alone, so this works however Obsidian splits
// or lazily draws a long page.

import { MarkdownRenderChild, MarkdownRenderer, sanitizeHTMLToDom, type MarkdownPostProcessorContext } from "obsidian";
import type QuirePlugin from "../main";

/** A toggle in a page, by 0-based line numbers. */
export interface Toggle {
	/** The line with <details>. */
	open: number;
	/** The line with </details>. */
	close: number;
	/** Whether it starts unfolded (<details open>). */
	initiallyOpen: boolean;
	/** The summary's inner HTML, like "Title" or "<h2>Title</h2>". */
	summary: string;
	/** The first line of the content (after the summary). */
	contentStart: number;
}

const OPEN = /^\s*<details(\s+open)?\s*>\s*(.*)$/i;
const CLOSE = /^\s*<\/details>\s*$/i;
const SUMMARY = /<summary>([\s\S]*?)<\/summary>/i;
const FENCE = /^\s*(```|~~~)/;

/** The outermost toggles in a text, skipping anything inside code blocks. */
export function findToggles(lines: string[], from = 0, to = lines.length): Toggle[] {
	const found: Toggle[] = [];
	let depth = 0;
	let current: Toggle | null = null;
	let inCode = false;
	for (let i = from; i < to; i++) {
		const line = lines[i];
		if (FENCE.test(line)) inCode = !inCode;
		if (inCode) continue;
		const open = OPEN.exec(line);
		if (open) {
			if (depth === 0) {
				// The summary is on the same line or the next one.
				const rest = open[2] || lines[i + 1] || "";
				const sameLine = !!open[2] && SUMMARY.test(open[2]);
				const summary = SUMMARY.exec(rest)?.[1] ?? "";
				current = { open: i, close: -1, initiallyOpen: !!open[1], summary, contentStart: sameLine || !summary ? i + 1 : i + 2 };
			}
			depth++;
			continue;
		}
		if (CLOSE.test(line) && depth > 0) {
			depth--;
			if (depth === 0 && current) {
				current.close = i;
				found.push(current);
				current = null;
			}
		}
	}
	return found;
}

/** Draws a toggle (and any toggles inside it) from the page's lines. */
async function renderToggle(plugin: QuirePlugin, toggle: Toggle, lines: string[], parent: HTMLElement, sourcePath: string, owner: MarkdownRenderChild): Promise<void> {
	const details = parent.createEl("details", { cls: "quire-toggle" });
	if (toggle.initiallyOpen) details.open = true;
	const summary = details.createEl("summary");
	summary.append(sanitizeHTMLToDom(toggle.summary));
	const body = details.createDiv({ cls: "quire-toggle-body" });
	await renderContent(plugin, lines, toggle.contentStart, toggle.close, body, sourcePath, owner);
}

/** Renders lines as Markdown, turning toggles among them into real toggles. */
async function renderContent(plugin: QuirePlugin, lines: string[], from: number, to: number, parent: HTMLElement, sourcePath: string, owner: MarkdownRenderChild): Promise<void> {
	let at = from;
	for (const inner of findToggles(lines, from, to)) {
		await renderMarkdown(plugin, lines.slice(at, inner.open).join("\n"), parent, sourcePath, owner);
		await renderToggle(plugin, inner, lines, parent, sourcePath, owner);
		at = inner.close + 1;
	}
	await renderMarkdown(plugin, lines.slice(at, to).join("\n"), parent, sourcePath, owner);
}

async function renderMarkdown(plugin: QuirePlugin, text: string, parent: HTMLElement, sourcePath: string, owner: MarkdownRenderChild): Promise<void> {
	if (!text.trim()) return;
	await MarkdownRenderer.render(plugin.app, text, parent.createDiv(), sourcePath, owner);
}

export function quireToggleProcessor(plugin: QuirePlugin) {
	return async (el: HTMLElement, ctx: MarkdownPostProcessorContext): Promise<void> => {
		if (!plugin.settings.renderQuireSyntax) return;
		const info = ctx.getSectionInfo(el);
		// Only Obsidian's own reading view says where a block is; nested renders are handled above.
		if (!info || !info.text.includes("<details")) return;
		const lines = info.text.split("\n");
		for (const toggle of findToggles(lines)) {
			if (info.lineStart === toggle.open) {
				// The block that opens the toggle becomes the whole toggle.
				el.empty();
				const owner = new MarkdownRenderChild(el);
				ctx.addChild(owner);
				await renderToggle(plugin, toggle, lines, el, ctx.sourcePath, owner);
				return;
			}
			if (info.lineStart > toggle.open && info.lineEnd <= toggle.close) {
				// Part of a toggle's content, or its closing tag: drawn inside the toggle instead.
				el.addClass("quire-toggle-hidden");
				return;
			}
		}
	};
}
