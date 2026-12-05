// Decides what to do with each page, given three snapshots:
//
//   base:   the version each side had at the end of the last sync
//   local:  what's in Obsidian now
//   remote: what's on the Quire server now
//
// Each snapshot maps a page path to its content hash (see rev.ts). Comparing
// each side with the base tells us which side changed. The rules never lose
// writing: when one side deleted a page the other side edited, the edit wins.
// This module is pure so the rules can be tested on their own.

export type PageAction =
	/** Send Obsidian's version to Quire. `baseRev` is "" when creating. */
	| { kind: "push"; path: string; baseRev: string }
	/** Bring Quire's version into Obsidian. */
	| { kind: "pull"; path: string }
	/** Both sides changed it differently: try a three-way merge. */
	| { kind: "merge"; path: string; baseRev: string }
	/** Deleted in Obsidian and unchanged in Quire: delete it in Quire. */
	| { kind: "deleteRemote"; path: string }
	/** Deleted in Quire and unchanged in Obsidian: delete it here. */
	| { kind: "deleteLocal"; path: string }
	/** Both sides already agree: just remember this version as the base. */
	| { kind: "adopt"; path: string; rev: string }
	/** Gone on both sides: forget it. */
	| { kind: "forget"; path: string };

export type Snapshot = Map<string, string>;

export interface PlanInput {
	base: Record<string, string>;
	local: Snapshot;
	remote: Snapshot;
	/** Pages with an unresolved conflict; they're left alone until settled. */
	skip?: Set<string>;
}

export function planPages({ base, local, remote, skip }: PlanInput): PageAction[] {
	const paths = new Set<string>([...Object.keys(base), ...local.keys(), ...remote.keys()]);
	const actions: PageAction[] = [];
	for (const path of [...paths].sort()) {
		if (skip?.has(path)) continue;
		const action = planOne(path, base[path], local.get(path), remote.get(path));
		if (action) actions.push(action);
	}
	return actions;
}

function planOne(path: string, b: string | undefined, l: string | undefined, r: string | undefined): PageAction | null {
	// Never synced before.
	if (b === undefined) {
		if (l !== undefined && r !== undefined) {
			return l === r ? { kind: "adopt", path, rev: l } : { kind: "merge", path, baseRev: "" };
		}
		if (l !== undefined) return { kind: "push", path, baseRev: "" };
		if (r !== undefined) return { kind: "pull", path };
		return null;
	}

	const localChanged = l !== b;
	const remoteChanged = r !== b;

	if (!localChanged && !remoteChanged) return null;

	if (localChanged && !remoteChanged) {
		// r === b here, so the page still exists in Quire.
		return l === undefined ? { kind: "deleteRemote", path } : { kind: "push", path, baseRev: b };
	}

	if (!localChanged && remoteChanged) {
		return r === undefined ? { kind: "deleteLocal", path } : { kind: "pull", path };
	}

	// Both sides changed.
	if (l === r) return l === undefined ? { kind: "forget", path } : { kind: "adopt", path, rev: l! };
	// Deleted here, edited in Quire: keep the edit.
	if (l === undefined) return { kind: "pull", path };
	// Deleted in Quire, edited here: put it back with the edit.
	if (r === undefined) return { kind: "push", path, baseRev: "" };
	return { kind: "merge", path, baseRev: b };
}
