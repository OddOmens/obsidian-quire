// Dialogs for making and moving pages and spaces, shared by the sidebar,
// the page menu, the overview and search.

import { Notice } from "obsidian";
import type QuirePlugin from "../main";
import { MoveTargetModal, TextPromptModal, type MoveTarget } from "../ui/modals";
import type { PageNode } from "./pages";

/** Spaces in Quire's order: those under no heading first, then each section's. */
export function orderedSpaces(plugin: QuirePlugin): string[] {
	const local = plugin.pages.localSpaces();
	const meta = plugin.state.meta;
	const sectioned = meta.sections.flatMap((s) => s.spaces);
	const known = meta.spaces.map((s) => s.name).filter((n) => local.includes(n));
	const loose = known.filter((n) => !sectioned.includes(n));
	const inSections = sectioned.filter((n) => local.includes(n));
	const extra = local.filter((n) => !known.includes(n)).sort((a, b) => a.localeCompare(b));
	return [...loose, ...extra, ...inSections];
}

/** Asks for a title and creates a page under a space or another page. */
export function promptNewPage(plugin: QuirePlugin, parentBase: string): void {
	new TextPromptModal(plugin.app, "New page", "Untitled", "Create", async (title) => {
		await plugin.pages.createPage(parentBase, title);
		if (parentBase.includes("/") && !plugin.settings.expanded.includes(parentBase)) {
			plugin.settings.expanded.push(parentBase);
			await plugin.saveSettings();
		}
	}).open();
}

/** Asks for a name, creates the space and shows it. */
export function promptNewSpace(plugin: QuirePlugin): void {
	new TextPromptModal(plugin.app, "New space", "", "Create", async (name) => {
		await plugin.pages.createSpace(name);
		plugin.settings.currentSpace = name;
		await plugin.saveSettings();
		plugin.refreshViews();
		plugin.scheduleSync();
	}).open();
}

/** Lets the person pick a space or a page to move a page under. */
export function promptMove(plugin: QuirePlugin, node: PageNode): void {
	const targets: MoveTarget[] = [];
	const walk = (nodes: PageNode[], space: string) => {
		for (const n of nodes) {
			if (n.base === node.base) continue; // not into itself or its sub-pages
			targets.push({ base: n.base, label: `${space} › ${n.base.split("/").slice(1).join(" › ")}` });
			walk(n.children, space);
		}
	};
	for (const space of orderedSpaces(plugin)) {
		targets.push({ base: space, label: space });
		walk(plugin.pages.tree(space), space);
	}
	new MoveTargetModal(plugin.app, targets, (target) => {
		const newBase = `${target.base}/${node.title}`;
		if (newBase === node.base) return;
		void plugin.pages.movePage(node, newBase).catch((err) => new Notice(`Couldn't move: ${err instanceof Error ? err.message : err}`));
	}).open();
}
