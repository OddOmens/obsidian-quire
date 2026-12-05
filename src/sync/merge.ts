// Three-way merge of a page edited in both Obsidian and Quire since the last
// sync. Edits to different lines combine cleanly; edits to the same lines are
// a conflict for the person to settle.

import { diff3Merge } from "node-diff3";

export interface MergeResult {
	/** True when both sides changed the same lines. */
	conflict: boolean;
	/** The merged text; with conflict markers when `conflict` is true. */
	text: string;
}

export const LOCAL_LABEL = "Obsidian";
export const REMOTE_LABEL = "Quire";

/** Merges `local` and `remote`, both edited from `base`, line by line. */
export function mergeText(base: string, local: string, remote: string): MergeResult {
	if (local === remote) return { conflict: false, text: local };
	if (local === base) return { conflict: false, text: remote };
	if (remote === base) return { conflict: false, text: local };

	const blocks = diff3Merge(local.split("\n"), base.split("\n"), remote.split("\n"), {
		excludeFalseConflicts: true,
	});
	const lines: string[] = [];
	let conflict = false;
	for (const block of blocks) {
		if (block.ok) {
			lines.push(...block.ok);
		} else if (block.conflict) {
			conflict = true;
			lines.push(`<<<<<<< ${LOCAL_LABEL}`, ...block.conflict.a, "=======", ...block.conflict.b, `>>>>>>> ${REMOTE_LABEL}`);
		}
	}
	return { conflict, text: lines.join("\n") };
}
