// The arrangement of spaces on Home: spaces under no heading first, then
// each section heading with its spaces. These functions change a layout
// without touching anything else, so the rules can be tested on their own;
// the Home view saves the result to Quire (POST /api/spaces/order).

import type { SpaceSection } from "../api/types";

export interface SpaceLayout {
	/** Spaces under no heading, in order. */
	loose: string[];
	sections: SpaceSection[];
}

/** Where a space can go: the loose group (null) or a section, by index. */
export type GroupRef = number | null;

/** Quire's limits on headings (backend vault/sections.go). */
export const MAX_SECTIONS = 50;
export const MAX_SECTION_NAME = 60;

/** The layout of the given spaces (in Quire's order) and headings. */
export function layoutOf(spaceNames: string[], sections: SpaceSection[]): SpaceLayout {
	const sectioned = new Set(sections.flatMap((s) => s.spaces));
	return {
		loose: spaceNames.filter((n) => !sectioned.has(n)),
		sections: sections.map((s) => ({ name: s.name, spaces: s.spaces.filter((n) => spaceNames.includes(n)) })),
	};
}

/** Every space in display order, as Quire's order file lists them. */
export function orderOf(layout: SpaceLayout): string[] {
	return [...layout.loose, ...layout.sections.flatMap((s) => s.spaces)];
}

function copy(layout: SpaceLayout): SpaceLayout {
	return { loose: [...layout.loose], sections: layout.sections.map((s) => ({ name: s.name, spaces: [...s.spaces] })) };
}

function group(layout: SpaceLayout, ref: GroupRef): string[] {
	return ref === null ? layout.loose : layout.sections[ref].spaces;
}

/** Moves a space into a group at an index (counted without the space itself). */
export function moveSpace(layout: SpaceLayout, name: string, to: GroupRef, index: number): SpaceLayout {
	const next = copy(layout);
	for (const g of [next.loose, ...next.sections.map((s) => s.spaces)]) {
		const i = g.indexOf(name);
		if (i >= 0) g.splice(i, 1);
	}
	const target = group(next, to);
	target.splice(Math.max(0, Math.min(index, target.length)), 0, name);
	return next;
}

/** A free heading name, like "New section 2". */
function freeName(layout: SpaceLayout, base: string): string {
	const taken = new Set(layout.sections.map((s) => s.name.toLowerCase()));
	for (let n = 1; ; n++) {
		const name = n === 1 ? base : `${base} ${n}`;
		if (!taken.has(name.toLowerCase())) return name;
	}
}

export function addSection(layout: SpaceLayout, base = "New section"): SpaceLayout {
	const next = copy(layout);
	if (next.sections.length >= MAX_SECTIONS) return next;
	next.sections.push({ name: freeName(next, base), spaces: [] });
	return next;
}

/** Removes a heading; its spaces join the spaces under no heading. */
export function removeSection(layout: SpaceLayout, index: number): SpaceLayout {
	const next = copy(layout);
	const [gone] = next.sections.splice(index, 1);
	if (gone) next.loose.push(...gone.spaces);
	return next;
}

/** Why a heading name can't be used, or null when it can. */
export function sectionNameProblem(layout: SpaceLayout, index: number, name: string): string | null {
	const clean = name.split(/\s+/).filter(Boolean).join(" ");
	if (!clean) return "A section needs a name.";
	if ([...clean].length > MAX_SECTION_NAME) return `Section names are ${MAX_SECTION_NAME} characters at most.`;
	if (layout.sections.some((s, i) => i !== index && s.name.toLowerCase() === clean.toLowerCase())) return `There's already a section called "${clean}".`;
	return null;
}

export function renameSection(layout: SpaceLayout, index: number, name: string): SpaceLayout {
	const next = copy(layout);
	next.sections[index].name = name.split(/\s+/).filter(Boolean).join(" ");
	return next;
}

/** Moves a heading (with its spaces) up or down. */
export function moveSection(layout: SpaceLayout, index: number, by: -1 | 1): SpaceLayout {
	const next = copy(layout);
	const to = index + by;
	if (to < 0 || to >= next.sections.length) return next;
	[next.sections[index], next.sections[to]] = [next.sections[to], next.sections[index]];
	return next;
}
