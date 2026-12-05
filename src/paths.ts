// Path rules shared by the sync engine and the organiser.
//
// Quire stores a vault as plain files: each top-level folder is a space, each
// `.md` file inside a space is a page, and a page's sub-pages live in a folder
// named after it (`Roadmap.md` + `Roadmap/Q1.md`). Pasted files go in a
// shared `attachments/` folder at the top. These helpers mirror the checks in
// Quire's backend (internal/vault/vault.go) so Obsidian never tries to sync a
// name the server would refuse.

export const ATTACHMENTS_DIR = "attachments";

/** Characters Quire refuses in any file or folder name. */
const FORBIDDEN_CHARS = /[:*?"<>|]/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** Whether a single path segment is a name Quire accepts. */
export function isValidName(segment: string): boolean {
	if (segment === "" || segment === "." || segment === "..") return false;
	if (segment.startsWith(".")) return false; // hidden files are never synced
	if (segment.trim() !== segment) return false;
	if (new TextEncoder().encode(segment).length > 255) return false;
	return !FORBIDDEN_CHARS.test(segment) && !CONTROL_CHARS.test(segment);
}

/** Whether every segment of a slash-separated path is valid. */
export function isValidPath(path: string): boolean {
	return path !== "" && path.split("/").every(isValidName);
}

export function isMarkdown(path: string): boolean {
	return path.toLowerCase().endsWith(".md");
}

/** The space (first folder) a path belongs to. */
export function spaceOf(path: string): string {
	const slash = path.indexOf("/");
	return slash < 0 ? path : path.slice(0, slash);
}

/** The folder a path sits in, or "" at the top. */
export function parentOf(path: string): string {
	const slash = path.lastIndexOf("/");
	return slash < 0 ? "" : path.slice(0, slash);
}

/** The last segment of a path. */
export function nameOf(path: string): string {
	return path.slice(path.lastIndexOf("/") + 1);
}

/** A page's title: its file name without `.md`. */
export function titleOf(path: string): string {
	return stripMd(nameOf(path));
}

/** A page path without `.md`, which is also the path of its sub-page folder. */
export function stripMd(path: string): string {
	return isMarkdown(path) ? path.slice(0, -3) : path;
}

/**
 * Whether a Quire path is a page the sync engine should handle: a valid
 * `.md` file inside a space, not inside `attachments/`.
 */
export function isSyncablePage(path: string): boolean {
	return (
		isMarkdown(path) &&
		path.includes("/") &&
		spaceOf(path) !== ATTACHMENTS_DIR &&
		isValidPath(path)
	);
}

/** Whether a Quire path is a file in the shared attachments folder. */
export function isAttachment(path: string): boolean {
	return path.startsWith(ATTACHMENTS_DIR + "/") && isValidPath(path);
}

/**
 * The name Quire's server gives an uploaded file (vault.AttachmentName):
 * spaces and characters that break Markdown links become dashes.
 */
export function quireAttachmentName(name: string): string {
	// eslint-disable-next-line no-control-regex
	let out = name.replace(/[ /\\:*?"<>|()[\]#%\u0000-\u001f]/g, "-");
	out = out.replace(/^[.-]+/, "");
	if (new TextEncoder().encode(out).length > 200) {
		const dot = out.lastIndexOf(".");
		let ext = dot > 0 ? out.slice(dot) : "";
		if (ext.length > 20) ext = "";
		let stem = ext ? out.slice(0, -ext.length) : out;
		while (new TextEncoder().encode(stem + ext).length > 200) stem = stem.slice(0, -1);
		out = stem + ext;
	}
	return out === "" || out === "-" ? "file" : out;
}

/**
 * The name Quire gives a page created from a title (server pageName):
 * characters file systems refuse become dashes.
 */
export function quirePageName(title: string): string {
	// eslint-disable-next-line no-control-regex
	let out = title.split(/\s+/).filter(Boolean).join(" ").replace(/[/\\:*?"<>|\u0000-\u001f]/g, "-");
	out = out.replace(/^\.+/, "");
	if ([...out].length > 120) out = [...out].slice(0, 120).join("").trim();
	return out === "" ? "Untitled" : out;
}

/**
 * Maps between paths in the Obsidian vault and paths in Quire. The Quire
 * folder can be the whole vault ("") or one folder inside it.
 */
export class PathMap {
	constructor(readonly root: string) {}

	/** The vault path for a Quire path. */
	toVault(quirePath: string): string {
		return this.root === "" ? quirePath : `${this.root}/${quirePath}`;
	}

	/** The Quire path for a vault path, or null when it's outside the Quire folder. */
	toQuire(vaultPath: string): string | null {
		if (this.root === "") return vaultPath;
		if (!vaultPath.startsWith(this.root + "/")) return null;
		return vaultPath.slice(this.root.length + 1);
	}
}

/** Normalises a folder setting: no leading or trailing slashes, "" for the vault root. */
export function normaliseFolder(folder: string): string {
	return folder.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}
