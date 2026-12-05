// Quire's arrangement and space settings, which it keeps in hidden files in
// its notes folder. The plugin keeps the same files in the vault, so they
// work without a server and survive switching to local-only mode:
//
//   .order.json            the order of the spaces
//   .sections.json         section headings and the spaces under each
//   Space/.space.json      a space's description, colour and icon
//   Folder/.order.json     the order of a folder's pages
//
// Sync treats each as one setting with a key ("arrangement", "space:Work",
// "order:Work/Roadmap") and compares it with the version both sides had at
// the last sync, as it does for pages. Each value is written in one fixed
// form (see the canonical* functions), so two sides that show the same
// thing always compare equal. A value of undefined means Quire's default:
// no custom order, no headings, or a space's default colour and no icon.
// This module is pure so the rules can be tested on their own.

import type { SpaceSection } from "../api/types";

export const ORDER_FILE = ".order.json";
export const SECTIONS_FILE = ".sections.json";
export const SPACE_FILE = ".space.json";

/** The key of the spaces' order and section headings. */
export const ARRANGEMENT_KEY = "arrangement";
export const spaceKey = (name: string) => `space:${name}`;
export const orderKey = (folder: string) => `order:${folder}`;

/** A space's settings as Quire keeps them in Space/.space.json. */
export interface SpaceSettings {
	description: string;
	color: string;
	/** A Lucide icon name; "" shows the space's initials. */
	icon: string;
}

/** The spaces' order and headings, as kept in .order.json and .sections.json. */
export interface Arrangement {
	/** Spaces not under a heading, in order. */
	order: string[];
	sections: SpaceSection[];
}

// --- Quire's own rules ------------------------------------------------------------

/** The colours Quire gives spaces (backend server/spaces.go). */
export const SPACE_COLOURS = ["#4c6ef5", "#12b886", "#fa5252", "#f59f00", "#7950f2", "#15aabf", "#e64980", "#82c91e"];

/**
 * The colour Quire gives a space without one: a hash of its name, computed
 * as Quire's Go code does (64-bit integer that wraps on overflow).
 */
export function defaultColor(name: string): string {
	let h = 0n;
	for (const ch of name) h = BigInt.asIntN(64, h * 31n + BigInt(ch.codePointAt(0)!));
	if (h < 0n) h = -h;
	return SPACE_COLOURS[Number(h % BigInt(SPACE_COLOURS.length))];
}

const HEX_COLOUR = /^#[0-9a-fA-F]{6}$/;
const ICON_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** The number of ASCII digits at the start of a string. */
function leadingDigits(s: string): number {
	let i = 0;
	while (i < s.length && s.charCodeAt(i) >= 48 && s.charCodeAt(i) <= 57) i++;
	return i;
}

/**
 * Quire's natural sort (vault.NaturalLess): ignores case and compares
 * numbers by value, so "Page 2" comes before "Page 10". Names Quire hasn't
 * been given an order for are listed this way, so the plugin must agree.
 */
export function naturalCompare(a: string, b: string): number {
	a = a.toLowerCase();
	b = b.toLowerCase();
	while (a !== "" && b !== "") {
		const da = leadingDigits(a);
		const db = leadingDigits(b);
		if (da > 0 && db > 0) {
			const na = a.slice(0, da).replace(/^0+/, "");
			const nb = b.slice(0, db).replace(/^0+/, "");
			if (na.length !== nb.length) return na.length - nb.length;
			if (na !== nb) return na < nb ? -1 : 1;
			a = a.slice(da);
			b = b.slice(db);
			continue;
		}
		const ra = a.codePointAt(0)!;
		const rb = b.codePointAt(0)!;
		if (ra !== rb) return ra - rb;
		const step = ra > 0xffff ? 2 : 1;
		a = a.slice(step);
		b = b.slice(step);
	}
	return a.length - b.length;
}

function isNaturallySorted(names: string[]): boolean {
	return names.every((n, i) => i === 0 || naturalCompare(names[i - 1], n) <= 0);
}

/** Names in `names` that are in `allowed`, each once, in their order. */
function keepKnown(names: unknown, allowed: Set<string>, used = new Set<string>()): string[] {
	if (!Array.isArray(names)) return [];
	const out: string[] = [];
	for (const n of names) {
		if (typeof n !== "string" || !allowed.has(n) || used.has(n)) continue;
		used.add(n);
		out.push(n);
	}
	return out;
}

// --- One fixed form for each setting ---------------------------------------------------

/**
 * The spaces' arrangement in its fixed form, limited to `spaces` (those on
 * both sides). Spaces under a heading go there; the rest are listed in
 * `order`, then any it leaves out in Quire's natural order. Undefined when
 * it's Quire's default: no headings, and the spaces in natural order.
 */
export function canonicalArrangement(order: unknown, sections: unknown, spaces: Set<string>): string | undefined {
	const used = new Set<string>();
	const usedNames = new Set<string>();
	const secs: SpaceSection[] = [];
	for (const raw of Array.isArray(sections) ? sections : []) {
		const name = typeof raw?.name === "string" ? raw.name.split(/\s+/).filter(Boolean).join(" ") : "";
		if (!name || usedNames.has(name.toLowerCase())) continue;
		usedNames.add(name.toLowerCase());
		secs.push({ name, spaces: keepKnown(raw.spaces, spaces, used) });
	}
	const listed = keepKnown(order, spaces, new Set(used));
	const rest = [...spaces].filter((n) => !used.has(n) && !listed.includes(n)).sort(naturalCompare);
	const loose = [...listed, ...rest];
	if (secs.length === 0 && isNaturallySorted(loose)) return undefined;
	return JSON.stringify({ order: loose, sections: secs } satisfies Arrangement);
}

/**
 * A space's settings in their fixed form, cleaned as Quire cleans them.
 * Undefined when they're Quire's defaults (no description, the default
 * colour, no icon), which is also what a missing .space.json means.
 */
export function canonicalSpace(name: string, file: unknown): string | undefined {
	const raw = file && typeof file === "object" ? (file as Partial<Record<keyof SpaceSettings, unknown>>) : null;
	const description = typeof raw?.description === "string" ? raw.description.split(/\s+/).filter(Boolean).join(" ").slice(0, 280) : "";
	const color = typeof raw?.color === "string" && HEX_COLOUR.test(raw.color) ? raw.color.toLowerCase() : defaultColor(name);
	const icon = typeof raw?.icon === "string" && raw.icon.length <= 48 && ICON_NAME.test(raw.icon) ? raw.icon : "";
	if (!description && color === defaultColor(name) && !icon) return undefined;
	return JSON.stringify({ description, color, icon } satisfies SpaceSettings);
}

/** A folder's page order limited to `children` (pages on both sides); undefined when there's none. */
export function canonicalOrder(names: unknown, children: Set<string>): string | undefined {
	const out = keepKnown(names, children);
	return out.length ? JSON.stringify(out) : undefined;
}

// --- Deciding what to do -------------------------------------------------------------

export type MetaAction =
	/** Send this device's value to Quire. */
	| { kind: "push"; key: string; value: string | undefined }
	/**
	 * Bring Quire's value here. `overrode` is true when this device had
	 * changed it too, and Quire's version won.
	 */
	| { kind: "pull"; key: string; value: string | undefined; overrode: boolean }
	/** Both sides agree: remember it as the base. */
	| { kind: "adopt"; key: string; value: string | undefined };

/**
 * Plans each setting, as the page planner does: whichever side changed it
 * since the last sync wins. When both changed it differently, Quire's
 * version wins: settings can't be merged line by line, and Quire is what
 * every other device sees. Never synced before (no base) counts as a
 * change on whichever side isn't at the default.
 */
export function planMeta(base: Record<string, string>, local: Map<string, string | undefined>, remote: Map<string, string | undefined>, keys: Iterable<string>): MetaAction[] {
	const actions: MetaAction[] = [];
	for (const key of [...new Set(keys)].sort()) {
		const b = base[key];
		const l = local.get(key);
		const r = remote.get(key);
		if (l === r) {
			if (b !== l) actions.push({ kind: "adopt", key, value: l });
			continue;
		}
		const localChanged = l !== b;
		const remoteChanged = r !== b;
		if (localChanged && !remoteChanged) actions.push({ kind: "push", key, value: l });
		else actions.push({ kind: "pull", key, value: r, overrode: localChanged });
	}
	return actions;
}
