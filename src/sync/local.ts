// The sync engine's view of the files on this device, in Quire paths.
// The plugin implements it on top of Obsidian's vault (obsidian-local.ts);
// tests implement it on a plain folder.

export interface LocalFileInfo {
	path: string;
	/** Unix milliseconds. */
	mtime: number;
	size: number;
}

export interface LocalStore {
	/** Every syncable page (see paths.isSyncablePage). */
	listPages(): Promise<LocalFileInfo[]>;
	/** Every file in attachments/. */
	listAttachments(): Promise<LocalFileInfo[]>;
	/** Top-level folders that could be spaces. */
	listSpaceFolders(): Promise<string[]>;
	/** Whether a folder holds any syncable page, at any depth. */
	folderHasPages(folder: string): Promise<boolean>;

	readText(path: string): Promise<string | null>;
	/** Creates or replaces a file, making parent folders as needed. */
	writeText(path: string, content: string): Promise<LocalFileInfo>;
	readBinary(path: string): Promise<ArrayBuffer | null>;
	writeBinary(path: string, data: ArrayBuffer): Promise<LocalFileInfo>;

	/** Moves a file or folder to the trash (recoverable). */
	trash(path: string): Promise<void>;
	/** Renames a file, updating links to it. */
	rename(from: string, to: string): Promise<void>;
	ensureFolder(path: string): Promise<void>;
	/** Removes a folder if nothing is left in it but its page order (.order.json), as Quire does. */
	removeFolderIfEmpty(path: string): Promise<void>;

	/** Reads one of Quire's hidden settings files (see sync/meta.ts); null when it's missing. */
	readMetaFile(path: string): Promise<string | null>;
	/** Writes one of Quire's hidden settings files, or removes it when `content` is null. */
	writeMetaFile(path: string, content: string | null): Promise<void>;
}

/** Remembers the content of each synced version, for three-way merges. */
export interface BaseStore {
	get(rev: string): Promise<string | null>;
	put(rev: string, content: string): Promise<void>;
	/** Deletes every stored version not in `keep`. */
	retain(keep: Set<string>): Promise<void>;
}
