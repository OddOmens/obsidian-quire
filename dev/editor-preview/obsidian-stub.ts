// The few Obsidian functions Quire's editor calls (editor/render.ts), for the
// preview page outside Obsidian. Math and diagrams use the same MathJax and
// Mermaid (and PDF.js) files Obsidian ships (build.mjs copies them from the installed
// app into lib/), loaded the way Obsidian loads them.

interface MathJaxGlobal {
	tex2chtml(source: string, options: { display: boolean }): HTMLElement;
	chtmlStylesheet(): HTMLStyleElement;
	startup: { promise: Promise<void> };
}

const win = window as unknown as { MathJax?: MathJaxGlobal | Record<string, unknown>; mermaid?: unknown };

function loadScript(src: string): Promise<void> {
	return new Promise((resolve, reject) => {
		const script = document.createElement("script");
		script.src = src;
		script.onload = () => resolve();
		script.onerror = () => reject(new Error(`Couldn't load ${src}`));
		document.head.appendChild(script);
	});
}

let mathJax: Promise<void> | null = null;
export function loadMathJax(): Promise<void> {
	mathJax ??= (() => {
		// Obsidian's own MathJax settings.
		win.MathJax = {
			tex: { inlineMath: [], displayMath: [], processEscapes: false, processEnvironments: false, processRefs: false },
			startup: { typeset: false },
			options: { enableMenu: false, renderActions: { assistiveMml: [] } },
		};
		return loadScript("lib/mathjax/tex-chtml-full.js").then(() => (win.MathJax as MathJaxGlobal).startup.promise);
	})();
	return mathJax;
}

export function renderMath(source: string, display: boolean): HTMLElement {
	return (win.MathJax as MathJaxGlobal).tex2chtml(source, { display });
}

let mathStyles: HTMLStyleElement | null = null;
/** Puts MathJax's stylesheet for what was rendered in the page, as Obsidian's finishRenderMath does. */
export async function finishRenderMath(): Promise<void> {
	const sheet = (win.MathJax as MathJaxGlobal).chtmlStylesheet();
	if (sheet !== mathStyles) {
		mathStyles?.remove();
		mathStyles = sheet;
		document.head.appendChild(sheet);
	}
}

let mermaid: Promise<unknown> | null = null;
export function loadMermaid(): Promise<unknown> {
	mermaid ??= loadScript("lib/mermaid.min.js").then(() => win.mermaid);
	return mermaid;
}

let pdfjs: Promise<unknown> | null = null;
/** Obsidian's PDF.js, with its worker, as Obsidian's loadPdfJs gives it. */
export function loadPdfJs(): Promise<unknown> {
	pdfjs ??= import(/* @vite-ignore */ new URL("lib/pdfjs/pdf.min.mjs", location.href).href).then((lib) => {
		lib.GlobalWorkerOptions.workerSrc = new URL("lib/pdfjs/pdf.worker.min.mjs", location.href).href;
		return lib;
	});
	return pdfjs;
}

// Globals Obsidian defines for its pop-out windows; its PDF.js uses them.
Object.assign(window, { activeWindow: window, activeDocument: document });

// Obsidian adds empty() to every element; render.ts uses it.
(HTMLElement.prototype as unknown as { empty(): void }).empty = function (this: HTMLElement) {
	this.replaceChildren();
};
