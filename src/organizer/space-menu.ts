// The space switcher's drop-down, drawn like Quire's own: each space with its
// coloured avatar, the current one ticked, section headings in small grey
// type, and the actions below with their icons. Obsidian's standard menu
// can't be used here: on macOS it becomes a native menu, which shows no
// custom icons or colours.

import { setIcon } from "obsidian";
import type QuirePlugin from "../main";
import { renderSpaceAvatar } from "./sidebar";

export interface SpaceMenuActions {
	showSpace: (name: string) => void;
	allSpaces: () => void;
	newSpace: () => void;
	arrange: () => void;
	settings: (name: string) => void;
	/** Asks how to delete a space (with its pages, or moving them out first). */
	deleteSpace?: (name: string) => void;
	/** Left out when there's no Quire trash (local only). */
	trash?: () => void;
}

/** Closes whichever space menu is open, so only one shows at a time. */
let closeOpenMenu: (() => void) | null = null;

export function openSpaceMenu(plugin: QuirePlugin, anchor: HTMLElement, spaces: string[], current: string, actions: SpaceMenuActions): void {
	closeOpenMenu?.();
	const meta = plugin.state.meta;
	const menu = document.body.createDiv({ cls: "quire-space-menu" });
	const rect = anchor.getBoundingClientRect();
	menu.style.left = `${Math.round(rect.left)}px`;
	menu.style.top = `${Math.round(rect.bottom + 4)}px`;
	menu.style.minWidth = `${Math.max(240, Math.round(rect.width))}px`;

	const items: HTMLElement[] = [];
	const close = () => {
		menu.remove();
		document.removeEventListener("mousedown", onOutside, true);
		document.removeEventListener("keydown", onKey, true);
		if (closeOpenMenu === close) closeOpenMenu = null;
	};
	const item = (parent: HTMLElement, label: string, onChoose: () => void, icon?: string): HTMLElement => {
		const row = parent.createDiv({ cls: "quire-space-menu-item", attr: { tabindex: "-1", role: "menuitem" } });
		if (icon) setIcon(row.createSpan({ cls: "quire-space-menu-icon" }), icon);
		row.createSpan({ text: label, cls: "quire-space-menu-label" });
		row.onclick = () => {
			close();
			onChoose();
		};
		row.onmouseenter = () => row.focus();
		items.push(row);
		return row;
	};
	const label = (text: string) => menu.createDiv({ text, cls: "quire-space-menu-heading" });
	const separator = () => menu.createDiv({ cls: "quire-space-menu-separator" });

	item(menu, "All spaces", actions.allSpaces, "layout-grid");
	separator();

	const sectioned = new Set(meta.sections.flatMap((s) => s.spaces));
	const spaceItem = (name: string) => {
		const row = item(menu, "", () => actions.showSpace(name));
		row.empty();
		row.addClass("is-space");
		renderSpaceAvatar(row, name, meta.spaces.find((s) => s.name === name), 20);
		row.createSpan({ text: name, cls: "quire-space-menu-label" });
		if (name === current) setIcon(row.createSpan({ cls: "quire-space-menu-check" }), "check");
	};
	const loose = spaces.filter((n) => !sectioned.has(n));
	if (loose.length) {
		label("Spaces");
		loose.forEach(spaceItem);
	}
	for (const section of meta.sections) {
		const names = section.spaces.filter((n) => spaces.includes(n));
		if (!names.length) continue;
		label(section.name);
		names.forEach(spaceItem);
	}

	separator();
	item(menu, "New space", actions.newSpace, "plus");
	item(menu, "Arrange spaces…", actions.arrange, "arrow-up-down");
	if (current) item(menu, `${current} settings…`, () => actions.settings(current), "settings");
	if (current && actions.deleteSpace) {
		const deleteSpace = actions.deleteSpace;
		item(menu, `Delete ${current}…`, () => deleteSpace(current), "trash").addClass("is-warning");
	}
	if (actions.trash) item(menu, "Trash", actions.trash, "trash-2");

	// Keep it on screen: scroll inside it when there are many spaces.
	menu.style.maxHeight = `${Math.max(200, window.innerHeight - rect.bottom - 16)}px`;

	const onOutside = (e: MouseEvent) => {
		if (!menu.contains(e.target as Node) && !anchor.contains(e.target as Node)) close();
	};
	const onKey = (e: KeyboardEvent) => {
		const at = items.indexOf(document.activeElement as HTMLElement);
		if (e.key === "Escape") close();
		else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			const next = items[(at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length];
			next?.focus();
			next?.scrollIntoView({ block: "nearest" });
		} else if (e.key === "Enter" && at >= 0) items[at].click();
		else return;
		e.preventDefault();
		e.stopPropagation();
	};
	document.addEventListener("mousedown", onOutside, true);
	document.addEventListener("keydown", onKey, true);
	closeOpenMenu = close;

	// Start on the current space, as Quire does.
	const currentRow = menu.querySelector<HTMLElement>(".quire-space-menu-check")?.parentElement;
	(currentRow ?? items[0])?.focus();
	currentRow?.scrollIntoView({ block: "nearest" });
}
