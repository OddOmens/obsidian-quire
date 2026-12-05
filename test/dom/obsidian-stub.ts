// A minimal stand-in for the parts of Obsidian's API the views use, so they
// can run in a simulated page (jsdom) in tests. Obsidian adds helpers like
// createDiv and setText to every element; these copy what they do.

type Opts = { text?: string; cls?: string; attr?: Record<string, string>; type?: string; value?: string; href?: string };

function apply(el: HTMLElement, o?: Opts | string): HTMLElement {
	if (typeof o === "string") {
		el.className = o;
		return el;
	}
	if (!o) return el;
	if (o.cls) el.className = o.cls;
	if (o.text !== undefined) el.textContent = o.text;
	if (o.type) el.setAttribute("type", o.type);
	if (o.value !== undefined) (el as HTMLInputElement).value = o.value;
	if (o.href) el.setAttribute("href", o.href);
	for (const [k, v] of Object.entries(o.attr ?? {})) el.setAttribute(k, v);
	return el;
}

export function installDomHelpers(): void {
	const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
	proto.createEl = function (this: HTMLElement, tag: string, o?: Opts) {
		return this.appendChild(apply(document.createElement(tag), o));
	};
	proto.createDiv = function (this: HTMLElement, o?: Opts) {
		return this.appendChild(apply(document.createElement("div"), o));
	};
	proto.createSpan = function (this: HTMLElement, o?: Opts) {
		return this.appendChild(apply(document.createElement("span"), o));
	};
	proto.empty = function (this: HTMLElement) {
		this.innerHTML = "";
	};
	proto.setText = function (this: HTMLElement, t: string) {
		this.textContent = t;
	};
	proto.addClass = function (this: HTMLElement, ...c: string[]) {
		this.classList.add(...c);
	};
	proto.removeClass = function (this: HTMLElement, ...c: string[]) {
		this.classList.remove(...c);
	};
	proto.toggleClass = function (this: HTMLElement, c: string, on: boolean) {
		this.classList.toggle(c, on);
	};
	proto.setAttr = function (this: HTMLElement, k: string, v: string) {
		this.setAttribute(k, v);
	};
	// jsdom lays nothing out, so it has no scrollIntoView; browsers and Obsidian do.
	if (!proto.scrollIntoView) proto.scrollIntoView = function () {};
	const g = globalThis as unknown as Record<string, unknown>;
	g.createDiv = (o?: Opts) => apply(document.createElement("div"), o);
	g.createSpan = (o?: Opts) => apply(document.createElement("span"), o);
	g.createEl = (tag: string, o?: Opts) => apply(document.createElement(tag), o);
}

export class TFile {}
export class TFolder {}
export class ItemView {
	containerEl = document.createElement("div");
	contentEl = this.containerEl.appendChild(document.createElement("div"));
	app: unknown;
	constructor(leaf: { app?: unknown }) {
		this.app = leaf?.app;
	}
	registerEvent(): void {}
	async setState(): Promise<void> {}
	async onOpen(): Promise<void> {}
	async onClose(): Promise<void> {}
	/** What Obsidian does to show a view: attach it to the tab, then start it. */
	async open(parent: HTMLElement): Promise<void> {
		parent.appendChild(this.containerEl);
		await this.onOpen();
	}
	async close(): Promise<void> {
		this.containerEl.remove();
		await this.onClose();
	}
}
export const setIcon = (el: HTMLElement, name: string) => el.setAttribute("data-icon", name);
export const setTooltip = () => {};
export const normalizePath = (p: string) => p;
export const debounce = <T extends (...a: never[]) => unknown>(fn: T) => fn;
export class Notice {
	constructor(readonly message: string) {}
}
export class Component {
	load(): void {}
	unload(): void {}
}
export class Modal {
	contentEl = document.createElement("div");
	modalEl = document.createElement("div");
	constructor(readonly app: unknown) {}
	open(): void {}
	close(): void {}
	setTitle(): this {
		return this;
	}
}
export class SuggestModal<T> extends Modal {
	declare _item?: T;
	setPlaceholder(): void {}
}
export class FuzzySuggestModal<T> extends SuggestModal<T> {}
export class Menu {
	addItem(): this {
		return this;
	}
	addSeparator(): this {
		return this;
	}
	showAtMouseEvent(): void {}
}
export class Setting {
	constructor(readonly containerEl: HTMLElement) {}
}
export class PluginSettingTab {}
export const MarkdownRenderer = { render: async () => {} };
export const prepareFuzzySearch = () => () => null;
export const Platform = { isDesktopApp: true, isMobile: false };
export class EditorSuggest<T> {
	context: { editor: unknown; start: unknown; end: unknown; file: unknown; query: string } | null = null;
	limit = 100;
	declare _item?: T;
	constructor(readonly app: unknown) {}
}
export class TextFileView extends ItemView {
	data = "";
	file: { path: string; basename: string; stat: { ctime: number; mtime: number; size: number } } | null = null;
	saves = 0;
	requestSave(): void {
		this.saves++;
	}
	async save(): Promise<void> {
		this.saves++;
	}
	async onRename(file: { path: string; basename: string; stat: { ctime: number; mtime: number; size: number } }): Promise<void> {
		this.file = file;
	}
	addAction(icon: string, title: string, callback: () => void): HTMLElement {
		const el = document.createElement("div");
		el.setAttribute("aria-label", title);
		el.setAttribute("data-icon", icon);
		el.onclick = callback;
		return el;
	}
}
