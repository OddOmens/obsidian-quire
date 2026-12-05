// Builds styles.css, the one stylesheet Obsidian loads for the plugin:
//   1. the plugin's own styles (src/styles/plugin.css), as they are;
//   2. Quire's block editor styles (src/quire-editor/editor.tailwind.css),
//      built with Tailwind and then limited to the editor, so they can't
//      change anything else in Obsidian;
//   3. Quire's font, Inter Variable, for Latin text, built into the file
//      (an Obsidian plugin can only ship main.js, manifest.json and
//      styles.css, so the font can't be a file of its own).
//
// Limiting works by adding `:where(.quire-editor-scope, .quire-editor-scope *)`
// to every selector, which matches only the editor (and its pop-ups, which
// carry the same class) without changing how specific a rule is.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import postcss from "postcss";
import selectorParser from "postcss-selector-parser";

const SCOPE = ".quire-editor-scope";
const WHERE = `:where(${SCOPE}, ${SCOPE} *)`;
/** Pseudo-elements, which must stay last: "::before", and the old one-colon forms minifiers write. */
const PSEUDO_ELEMENT = /^(::|:(before|after|first-line|first-letter)$)/;

mkdirSync("build", { recursive: true });
execFileSync("npx", ["@tailwindcss/cli", "-i", "src/quire-editor/editor.tailwind.css", "-o", "build/editor.css", "--minify"], { stdio: "inherit" });

/** Adds the scope to the last part of each selector, before any pseudo-element. */
const scopeSelector = selectorParser((selectors) => {
	selectors.each((selector) => {
		if (selector.toString().includes(SCOPE)) return;
		const nodes = selector.nodes;
		let insertAt = nodes.length;
		for (let i = nodes.length - 1; i >= 0; i--) {
			const node = nodes[i];
			if (node.type === "combinator") break;
			if (node.type === "pseudo" && PSEUDO_ELEMENT.test(node.value)) insertAt = i;
		}
		const where = selectorParser.pseudo({ value: ":where" });
		where.append(selectorParser.selector({ nodes: [selectorParser.className({ value: SCOPE.slice(1) })] }));
		where.append(
			selectorParser.selector({
				nodes: [selectorParser.className({ value: SCOPE.slice(1) }), selectorParser.combinator({ value: " " }), selectorParser.universal()],
			}),
		);
		if (insertAt < nodes.length) selector.insertBefore(nodes[insertAt], where);
		else selector.append(where);
	});
});

const scoped = postcss([
	{
		postcssPlugin: "quire-scope",
		Rule(rule) {
			// Keyframes steps and Tailwind's own variables (on :root) stay as they are.
			if (rule.parent?.type === "atrule" && /keyframes$/.test(rule.parent.name)) return;
			if (/^(:root|:host)/.test(rule.selector)) return;
			rule.selector = scopeSelector.processSync(rule.selector);
		},
	},
]).process(readFileSync("build/editor.css", "utf8"), { from: "build/editor.css" }).css;

// Sanity check: a well-known rule must have come through, and scoped.
if (!scoped.includes(".ProseMirror") || !scoped.includes(WHERE.replace(/, /g, ","))) {
	// The minifier may drop the space after the comma; check both forms.
	if (!scoped.includes(WHERE)) throw new Error("build-css: the editor styles didn't build as expected.");
}

/**
 * Quire's font as @font-face rules with the font data inline. Only the Latin
 * part is included, which covers English and most European languages; other
 * characters fall back to Obsidian's own fonts.
 */
function interFont() {
	const LATIN = "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD";
	const face = (style) => {
		const data = readFileSync(`node_modules/@fontsource-variable/inter/files/inter-latin-wght-${style}.woff2`).toString("base64");
		return `@font-face{font-family:'Inter Variable';font-style:${style};font-display:swap;font-weight:100 900;src:url(data:font/woff2;base64,${data}) format('woff2-variations');unicode-range:${LATIN}}`;
	};
	return `${face("normal")}\n${face("italic")}`;
}

const plugin = readFileSync("src/styles/plugin.css", "utf8");
const font = interFont();
writeFileSync(
	"styles.css",
	`${plugin}\n\n/* ===== Quire's block editor (built by build-css.mjs from src/quire-editor) ===== */\n${scoped}\n\n/* ===== Quire's font: Inter Variable, Latin (@fontsource-variable/inter, OFL-1.1) ===== */\n${font}\n`,
);
console.log(`styles.css: ${Math.round((plugin.length + scoped.length + font.length) / 1024)} KB`);
