// A small client for Quire's JSON API.
//
// The HTTP call itself is injected (`Transport`), so the plugin can use
// Obsidian's requestUrl (which works on mobile and isn't subject to CORS)
// while tests use Node's fetch against a real server.

import type {
	AttachmentInfo,
	CalendarEvent,
	LinkPreview,
	Revision,
	Share,
	TrashItem,
	FormulaResult,
	Note,
	Session,
	Space,
	SpaceSection,
	TableData,
	Tree,
} from "./types";

export interface TransportRequest {
	url: string;
	method: string;
	headers: Record<string, string>;
	body?: string | ArrayBuffer;
}

export interface TransportResponse {
	status: number;
	/** The body as text; empty for binary downloads. */
	text: string;
	arrayBuffer: ArrayBuffer;
}

export type Transport = (request: TransportRequest) => Promise<TransportResponse>;

/** An error from Quire, with the HTTP status and the parsed JSON body. */
export class QuireError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly body: Record<string, unknown> = {},
	) {
		super(message);
		this.name = "QuireError";
	}
}

/** Thrown when the server can't be reached at all (offline, wrong address). */
export class UnreachableError extends Error {
	constructor(cause: unknown) {
		super(`Can't reach Quire: ${cause instanceof Error ? cause.message : String(cause)}`);
		this.name = "UnreachableError";
	}
}

/** A multipart/form-data body, as a browser sends a form: text fields and files. */
function multipart(fields: [string, string | { name: string; data: ArrayBuffer }][]): { body: ArrayBuffer; type: string } {
	const boundary = "----QuireObsidian" + Math.random().toString(16).slice(2);
	const encoder = new TextEncoder();
	const parts: Uint8Array[] = [];
	for (const [key, value] of fields) {
		if (typeof value === "string") {
			parts.push(encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`));
		} else {
			parts.push(
				encoder.encode(
					`--${boundary}\r\nContent-Disposition: form-data; name="${key}"; filename="${value.name.replace(/"/g, "")}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
				),
			);
			parts.push(new Uint8Array(value.data));
			parts.push(encoder.encode("\r\n"));
		}
	}
	parts.push(encoder.encode(`--${boundary}--\r\n`));
	const body = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		body.set(p, at);
		at += p.length;
	}
	return { body: body.buffer, type: `multipart/form-data; boundary=${boundary}` };
}

/** Encodes each segment of a path for use in a URL. */
function encodePath(path: string): string {
	return path.split("/").map(encodeURIComponent).join("/");
}

export class QuireClient {
	constructor(
		private readonly transport: Transport,
		private readonly baseUrl: () => string,
		private readonly token: () => string | null,
		/** Sent with writes so this client can ignore its own change events. */
		readonly clientId: string,
	) {}

	private async call(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<TransportResponse> {
		const base = this.baseUrl().replace(/\/+$/, "");
		if (!base) throw new QuireError("Set the address of your Quire server in the plugin settings first.", 0);
		const headers: Record<string, string> = {
			"X-Client-Id": this.clientId,
			"X-Timezone": Intl.DateTimeFormat().resolvedOptions().timeZone,
			...extra,
		};
		const token = this.token();
		if (token) headers["Authorization"] = `Bearer ${token}`;
		let payload: string | ArrayBuffer | undefined;
		if (body instanceof ArrayBuffer) {
			payload = body;
		} else if (body !== undefined) {
			headers["Content-Type"] = "application/json";
			payload = JSON.stringify(body);
		}
		let response: TransportResponse;
		try {
			response = await this.transport({ url: base + path, method, headers, body: payload });
		} catch (err) {
			throw new UnreachableError(err);
		}
		if (response.status >= 400) {
			let parsed: Record<string, unknown> = {};
			try {
				parsed = JSON.parse(response.text) as Record<string, unknown>;
			} catch {
				// Not JSON (a proxy's error page, say); the status is enough.
			}
			const message = typeof parsed.error === "string" ? parsed.error : `Quire answered ${response.status}`;
			throw new QuireError(message, response.status, parsed);
		}
		return response;
	}

	private async json<T>(method: string, path: string, body?: unknown): Promise<T> {
		const res = await this.call(method, path, body);
		return (res.text ? JSON.parse(res.text) : null) as T;
	}

	// --- Signing in ---------------------------------------------------------

	session(): Promise<Session> {
		return this.json("GET", "/api/auth/session");
	}

	/**
	 * Signs in and returns a session token. Throws a QuireError with
	 * `body.twoFactor === true` when a two-factor code is needed.
	 */
	async login(password: string, code: string, device: string): Promise<string> {
		const res = await this.json<{ token?: string }>("POST", "/api/auth/login", { password, code, device });
		if (!res?.token) throw new QuireError("Quire didn't return a session token.", 500);
		return res.token;
	}

	async logout(): Promise<void> {
		await this.call("POST", "/api/auth/logout", {});
	}

	// --- Spaces ---------------------------------------------------------------

	spaces(): Promise<Space[]> {
		return this.json("GET", "/api/spaces");
	}

	/** The space menu's headings. Quire answers null when there are none, so that's turned into an empty list. */
	async sections(): Promise<SpaceSection[]> {
		return (await this.json<SpaceSection[] | null>("GET", "/api/sections")) ?? [];
	}

	createSpace(name: string): Promise<Space> {
		return this.json("POST", "/api/spaces", { name });
	}

	async deleteSpace(name: string): Promise<void> {
		await this.call("DELETE", `/api/spaces/${encodeURIComponent(name)}`);
	}

	// --- Pages ----------------------------------------------------------------

	tree(): Promise<Tree> {
		return this.json("GET", "/api/tree");
	}

	note(path: string): Promise<Note> {
		return this.json("GET", `/api/notes/${encodePath(path)}`);
	}

	/**
	 * Saves a page, creating it when it doesn't exist. With `baseRev`, Quire
	 * refuses (409) if the page changed since that version.
	 */
	saveNote(path: string, content: string, baseRev: string, conflict = false): Promise<Note> {
		return this.json("PUT", `/api/notes/${encodePath(path)}`, { content, baseRev, conflict });
	}

	/** Moves a page and its sub-pages to Quire's trash. */
	async deleteNote(path: string): Promise<void> {
		await this.call("DELETE", `/api/notes/${encodePath(path)}`);
	}

	/** Moves or renames a page with its sub-pages; Quire rewrites links to it. */
	move(from: string, to: string): Promise<{ path: string; updated: string[] }> {
		return this.json("POST", "/api/move", { from, to });
	}

	/** Places a page under `parent`, before the sibling `before` (or last). */
	async reorder(path: string, parent: string, before: string): Promise<void> {
		await this.call("POST", "/api/reorder", { path, parent, before });
	}

	// --- Attachments ----------------------------------------------------------

	async attachments(): Promise<AttachmentInfo[]> {
		const res = await this.json<{ items: AttachmentInfo[] }>("GET", "/api/attachments");
		return res.items ?? [];
	}

	async download(path: string): Promise<ArrayBuffer> {
		const res = await this.call("GET", `/api/files/${encodePath(path)}`);
		return res.arrayBuffer;
	}

	/** Uploads a file to attachments/; Quire may rename it, so use the returned path. */
	async upload(name: string, data: ArrayBuffer): Promise<{ path: string }> {
		const form = multipart([["file", { name, data }]]);
		const res = await this.call("POST", "/api/attachments", form.body, { "Content-Type": form.type });
		return JSON.parse(res.text) as { path: string };
	}

	/**
	 * Any call to Quire's API, for Quire's own components (its database
	 * component, inside the block editor): JSON in and out, or a form with a
	 * file. Failures are QuireErrors, as for every other call.
	 */
	async request<T>(method: string, path: string, body?: unknown): Promise<T> {
		let res: TransportResponse;
		if (body instanceof FormData) {
			const fields: [string, string | { name: string; data: ArrayBuffer }][] = [];
			for (const [key, value] of body.entries()) {
				fields.push([key, typeof value === "string" ? value : { name: value.name, data: await value.arrayBuffer() }]);
			}
			const form = multipart(fields);
			res = await this.call(method, path, form.body, { "Content-Type": form.type });
		} else {
			res = await this.call(method, path, body);
		}
		return (res.text ? JSON.parse(res.text) : undefined) as T;
	}

	/** Moves unused attachments to Quire's trash; ones a page still uses are kept. */
	async trashAttachments(paths: string[]): Promise<void> {
		await this.call("POST", "/api/attachments/trash", { paths });
	}

	// --- Databases and formulas -----------------------------------------------

	table(path: string): Promise<TableData> {
		return this.json("GET", `/api/tables/${encodePath(path)}`);
	}

	/** A database's rows as the CSV file Quire downloads. */
	async exportTable(path: string): Promise<string> {
		return (await this.call("GET", `/api/tables/${encodePath(path)}/export`)).text;
	}

	formulas(path: string, formulas: string[]): Promise<FormulaResult[]> {
		return this.json("POST", "/api/formulas", { path, formulas });
	}

	// --- History, trash and sharing -----------------------------------------------

	history(path: string): Promise<Revision[]> {
		return this.json("GET", `/api/history/${encodePath(path)}`);
	}

	revision(id: number): Promise<Revision> {
		return this.json("GET", `/api/revisions/${id}`);
	}

	/** Makes an old version the page's current one; the replaced version stays in history. */
	restoreRevision(id: number): Promise<Note> {
		return this.json("POST", `/api/revisions/${id}/restore`, {});
	}

	async trash(): Promise<{ items: TrashItem[]; retentionDays: number }> {
		const res = await this.json<{ items: TrashItem[] | null; retentionDays: number }>("GET", "/api/trash");
		return { items: res.items ?? [], retentionDays: res.retentionDays };
	}

	restoreTrash(id: string): Promise<{ path: string; page?: string; space?: string }> {
		return this.json("POST", `/api/trash/${encodeURIComponent(id)}/restore`, {});
	}

	async shares(path: string): Promise<Share[]> {
		return (await this.json<Share[] | null>("GET", `/api/shares?path=${encodeURIComponent(path)}`)) ?? [];
	}

	createShare(path: string): Promise<Share> {
		return this.json("POST", "/api/shares", { path });
	}

	async deleteShare(token: string): Promise<void> {
		await this.call("DELETE", `/api/shares/${encodeURIComponent(token)}`);
	}

	/** The public address of a share link. */
	shareUrl(token: string): string {
		return `${this.baseUrl().replace(/\/+$/, "")}/share/${encodeURIComponent(token)}`;
	}

	// --- Spaces: settings and order -------------------------------------------------

	/** Changes a space's description, colour (#rrggbb) or icon (a Lucide name, "" to clear). */
	updateSpace(name: string, changes: { description?: string; color?: string; icon?: string }): Promise<Space> {
		return this.json("PATCH", `/api/spaces/${encodeURIComponent(name)}`, changes);
	}

	/**
	 * Puts the spaces in a new order; ones left out keep their place after
	 * these. With `sections`, also sets the headings and the spaces under each.
	 */
	arrangeSpaces(names: string[], sections?: SpaceSection[]): Promise<Space[]> {
		return this.json("POST", "/api/spaces/order", sections ? { names, sections } : { names });
	}

	// --- Calendar and link previews ---------------------------------------------------

	async calendar(from: string, to: string): Promise<CalendarEvent[]> {
		return (await this.json<CalendarEvent[] | null>("GET", `/api/calendar?from=${from}&to=${to}`)) ?? [];
	}

	linkPreview(url: string): Promise<LinkPreview> {
		return this.json("GET", `/api/link-preview?url=${encodeURIComponent(url)}`);
	}

	// --- Database rows ------------------------------------------------------------------

	/** Adds a row; cells are text as typed, by column id. */
	async addRow(path: string, cells: Record<string, string>): Promise<void> {
		await this.call("POST", `/api/tables/${encodePath(path)}/rows`, { rows: [{ cells }], before: "" });
	}

	/** Changes cells of a row; Quire checks each value against its column (400 when it doesn't fit). */
	async updateRow(path: string, id: string, cells: Record<string, string>): Promise<void> {
		await this.call("PATCH", `/api/tables/${encodePath(path)}/rows`, { rows: [{ id, cells }] });
	}

	async deleteRows(path: string, ids: string[]): Promise<void> {
		await this.call("POST", `/api/tables/${encodePath(path)}/rows/delete`, { ids });
	}

	/** The web address of a space's overview in Quire's own app. */
	spaceUrl(space: string): string {
		return `${this.baseUrl().replace(/\/+$/, "")}/s/${encodeURIComponent(space)}`;
	}

	/** The web address of a page in Quire's own app. */
	pageUrl(path: string): string {
		return `${this.baseUrl().replace(/\/+$/, "")}/p/${encodePath(path)}`;
	}
}
