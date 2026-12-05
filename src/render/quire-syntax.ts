// Shows Quire's own Markdown extensions in Obsidian:
//   @2026-11-20      a date (a due date on a to-do), shown as a chip
//   {{ formula }}    a live value from Quire's databases, worked out by the server

import { RangeSetBuilder } from "@codemirror/state";
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from "@codemirror/view";
import type { MarkdownPostProcessorContext } from "obsidian";
import { formatValue } from "../organizer/database";
import type QuirePlugin from "../main";

const DATE = /(^|[\s(])@(\d{4}-\d{2}-\d{2})\b/g;
const FORMULA = /\{\{\s*([\s\S]+?)\s*\}\}/g;

/** Text nodes under `el`, skipping code, where Quire doesn't read either syntax. */
function textNodes(el: HTMLElement): Text[] {
	const out: Text[] = [];
	const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
		acceptNode: (node) => (node.parentElement?.closest("code, pre") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
	});
	while (walker.nextNode()) out.push(walker.currentNode as Text);
	return out;
}

/** Replaces each match in a text node with an element made by `make`. */
function replaceMatches(node: Text, pattern: RegExp, make: (m: RegExpExecArray) => [string, HTMLElement]): void {
	const text = node.data;
	pattern.lastIndex = 0;
	let m: RegExpExecArray | null;
	let last = 0;
	const frag = document.createDocumentFragment();
	while ((m = pattern.exec(text))) {
		const [prefix, el] = make(m);
		frag.append(text.slice(last, m.index) + prefix, el);
		last = m.index + m[0].length;
	}
	if (last === 0) return;
	frag.append(text.slice(last));
	node.replaceWith(frag);
}

/** Reading view: date chips and formula values. */
export function quirePostProcessor(plugin: QuirePlugin) {
	return async (el: HTMLElement, ctx: MarkdownPostProcessorContext): Promise<void> => {
		if (!plugin.settings.renderQuireSyntax) return;
		const quirePath = plugin.paths.toQuire(ctx.sourcePath);
		renderTableOfContents(plugin, el, ctx.sourcePath);

		const formulas: { expr: string; el: HTMLElement }[] = [];
		for (const node of textNodes(el)) {
			replaceMatches(node, DATE, (m) => [m[1], createSpan({ cls: "quire-date", text: m[2] })]);
		}
		for (const node of textNodes(el)) {
			replaceMatches(node, FORMULA, (m) => {
				const span = createSpan({ cls: "quire-formula", text: "…", attr: { "aria-label": m[1] } });
				formulas.push({ expr: m[1], el: span });
				return ["", span];
			});
		}
		if (!formulas.length) return;
		if (quirePath === null || !plugin.isSignedIn()) {
			for (const f of formulas) f.el.setText(`{{ ${f.expr} }}`);
			return;
		}
		try {
			const results = await plugin.client.formulas(quirePath, formulas.map((f) => f.expr));
			formulas.forEach((f, i) => {
				const r = results[i];
				if (r?.error) {
					f.el.setText("#ERROR");
					f.el.addClass("is-error");
					f.el.setAttr("aria-label", r.error);
				} else f.el.setText(formatValue(r?.value ?? null));
			});
		} catch {
			// Offline or signed out: show the formula itself, as Quire's shared pages do.
			for (const f of formulas) f.el.setText(`{{ ${f.expr} }}`);
		}
	};
}

const dateMark = Decoration.mark({ class: "quire-date-src" });

/** Live preview and source mode: highlight @dates as you type. */
export function dateHighlighter(plugin: QuirePlugin) {
	return ViewPlugin.fromClass(
		class {
			decorations: DecorationSet;
			constructor(view: EditorView) {
				this.decorations = this.build(view);
			}
			update(update: ViewUpdate) {
				if (update.docChanged || update.viewportChanged) this.decorations = this.build(update.view);
			}
			build(view: EditorView): DecorationSet {
				const builder = new RangeSetBuilder<Decoration>();
				if (!plugin.settings.renderQuireSyntax) return builder.finish();
				for (const { from, to } of view.visibleRanges) {
					const text = view.state.doc.sliceString(from, to);
					DATE.lastIndex = 0;
					let m: RegExpExecArray | null;
					while ((m = DATE.exec(text))) {
						const start = from + m.index + m[1].length;
						builder.add(start, start + 1 + m[2].length, dateMark);
					}
				}
				return builder.finish();
			}
		},
		{ decorations: (v) => v.decorations },
	);
}

/** Replaces a "[TOC]" paragraph with the page's headings as links, as Quire shows it. */
function renderTableOfContents(plugin: QuirePlugin, el: HTMLElement, sourcePath: string): void {
	for (const p of Array.from(el.querySelectorAll("p"))) {
		if (p.textContent?.trim() !== "[TOC]") continue;
		const file = plugin.app.vault.getFileByPath(sourcePath);
		const headings = file ? (plugin.app.metadataCache.getFileCache(file)?.headings ?? []) : [];
		const toc = createDiv({ cls: "quire-toc" });
		if (!headings.length) toc.createDiv({ text: "Headings on this page will be listed here.", cls: "quire-muted" });
		const top = Math.min(...headings.map((h) => h.level));
		for (const h of headings) {
			const a = toc.createEl("a", { text: h.heading, cls: "internal-link" });
			a.style.paddingLeft = `${(h.level - top) * 1.2}em`;
			a.onclick = (e) => {
				e.preventDefault();
				void plugin.app.workspace.openLinkText(`#${h.heading}`, sourcePath);
			};
		}
		p.replaceWith(toc);
	}
}
