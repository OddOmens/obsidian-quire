// Shapes of Quire's JSON API, as the server returns them (see Quire's README
// "API" section and frontend/src/lib/api.ts).

export interface NoteMeta {
	path: string;
	title: string;
	folder: string;
	mtime: number;
	size: number;
	/** Content hash; see sync/rev.ts. */
	rev: string;
	words: number;
	excerpt: string;
	tags: string[];
	/** "database" for a page with rows and columns. */
	kind?: "database";
}

export interface Note extends NoteMeta {
	content: string;
	/** Lines that look like passwords or keys. */
	warnings?: SecretWarning[];
	/** A folder of sub-pages with no page file of its own yet. */
	virtual?: boolean;
}

export interface Tree {
	notes: NoteMeta[];
	folders: string[];
	/** Each folder's custom page order (page names); others follow alphabetically. */
	order?: Record<string, string[]>;
}

export interface Space {
	name: string;
	description: string;
	/** `#rrggbb` */
	color: string;
	/** A Lucide icon name, which Obsidian's setIcon understands. */
	icon?: string;
	/** The heading it's under in the space menu, if any. */
	section?: string;
	pages: number;
	updated: number;
}

export interface SpaceSection {
	name: string;
	spaces: string[];
}

export interface AttachmentInfo {
	path: string;
	size: number;
	mtime: number;
	pages: string[];
}

export interface Session {
	authenticated: boolean;
	setupRequired: boolean;
	version: string;
}

export interface Column {
	id: string;
	name: string;
	type: string;
	description?: string;
	format?: string;
	decimals?: number;
	currency?: string;
	options?: { value?: string; name?: string; color?: string }[];
}

export interface View {
	id: string;
	name: string;
	/** "table", "board", "calendar", "gallery" or "chart" */
	type: string;
	hidden?: string[];
	/** Board: the select column that makes the lanes. */
	groupBy?: string;
	sorts?: { column: string; desc?: boolean }[];
}

export interface Schema {
	version: number;
	columns: Column[];
	views: View[];
}

export interface Row {
	id: string;
	created: string;
	cells: Record<string, string>;
}

/** A worked-out formula value: dates come as {date}, errors as {error, message}. */
export type FormulaValue =
	| null
	| number
	| string
	| boolean
	| { date: string }
	| { error: string; message: string }
	| FormulaValue[];

export interface TableData {
	path: string;
	rev: string;
	schema: Schema;
	rows: Row[];
	/** Computed columns: row id, then column id. */
	values: Record<string, Record<string, FormulaValue>>;
	/** Titles of linked rows: relation column id, then row id. */
	related: Record<string, Record<string, string>>;
}

export interface FormulaResult {
	value: FormulaValue;
	error?: string;
}

/** A server-sent event: something changed in the vault. */
export interface ChangeEvent {
	/** "changed" (page contents) or "tree" (pages added, moved or removed). */
	type: string;
	paths: string[];
	/** The X-Client-Id of the client that made the change. */
	origin?: string;
}

/** A saved version of a page. `content` is only filled in by GET /api/revisions/{id}. */
export interface Revision {
	id: number;
	path: string;
	created: number;
	updated: number;
	/** What made it: "edit", "external", "restore", "conflict", "imported"… */
	source: string;
	size: number;
	content?: string;
}

export interface TrashItem {
	id: string;
	path: string;
	/** "page", "space" or "attachment" */
	kind: string;
	deletedAt: number;
	pages: number;
}

export interface Share {
	token: string;
	path: string;
	created: number;
}

/** A dated database row or a dated line on a page, for the calendar. */
export interface CalendarEvent {
	path: string;
	table: string;
	/** Empty for a line of a page. */
	row: string;
	title: string;
	start: string;
	end?: string;
	color?: string;
	label?: string;
	done?: boolean;
	/** Unset for a database row; "task" or "date" for a line of a page. */
	kind?: "task" | "date";
	line?: number;
}

export interface LinkPreview {
	title?: string;
	description?: string;
	site?: string;
	image?: string;
	icon?: string;
}

/** Something on a page that looks like a secret; never includes the value. */
export interface SecretWarning {
	kind: string;
	label: string;
	line: number;
	preview: string;
}
