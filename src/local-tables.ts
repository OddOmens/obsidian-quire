// Quire's database API, answered from the vault's own files, for when the
// plugin works without a Quire server ("Local only").
//
// Quire's database component (src/quire-editor/components/database) talks to
// Quire's server: it reads a database with GET /api/tables/<page> and changes
// it with calls like PATCH …/rows. With a server, the plugin passes those
// calls on. Without one, this module answers them by reading and writing the
// database's two files the way Quire's server does
// (backend/internal/table and server/tables.go in Quire):
//
//   Page.csv           the rows: _id, _created, then one column per stored
//                      column, by name;
//   Page.schema.json   the columns, views and forms.
//
// Typed values are stored as Quire stores them (numbers without formatting,
// dates as YYYY-MM-DD, checkboxes as "true", new select values added as
// options), so Quire reads the files back exactly. What needs Quire's
// formula engine (formula and rollup columns, previews, history, forms,
// importing) isn't available here and says so.

import { ApiError, type Column, type FormulaValue, type Schema, type TableData, type TableInfo, type View } from "@/lib/api";
import { rev } from "./sync/rev";

/** How the local tables reach the vault: Quire paths, relative to the Quire folder. */
export interface TableFiles {
	/** A file's text, or null when it doesn't exist. */
	read(path: string): Promise<string | null>;
	write(path: string, text: string): Promise<void>;
	/** Every database page (its .md path), with its title. */
	databases(): Promise<{ path: string; title: string }[]>;
}

/** The kinds of column whose values are typed in and stored in the CSV. */
const STORED = new Set(["text", "number", "select", "multi", "date", "checkbox", "url", "email", "phone", "page", "relation", "file"]);
const KNOWN = new Set([...STORED, "formula", "rollup", "created"]);
const VIEW_TYPES = new Set(["table", "board", "calendar", "chart", "gallery"]);
/** Colours given to new select options, in turn, as Quire does. */
const OPTION_COLORS = ["gray", "blue", "green", "amber", "red", "purple", "pink", "teal", "orange", "brown"];
const ID_HEADER = "_id";
const CREATED_HEADER = "_created";
const MAX_ROWS = 50_000;
const MAX_COLUMNS = 200;
const MAX_CELL = 100_000;
const NO_SERVER = "This needs a Quire server. Connect one in Settings → Quire to use formulas, history, forms and importing.";

/** A database as stored: its schema and rows. `changed` means reading it repaired something. */
interface Table {
	schema: Schema;
	rows: { id: string; created: string; cells: Record<string, string> }[];
	changed: boolean;
}

/** A value someone typed that doesn't fit its column; answered as a 400, as Quire's server does. */
function inputError(message: string): ApiError {
	return new ApiError(400, message.charAt(0).toUpperCase() + message.slice(1));
}

// --- Ids, names and CSV -------------------------------------------------------

/** A short random id for a row, column, view or form, as Quire makes them. */
export function newId(prefix: string): string {
	const alphabet = "abcdefghijkmnopqrstuvwxyz23456789";
	const bytes = crypto.getRandomValues(new Uint8Array(8));
	return prefix + Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

function validId(id: string): boolean {
	return id !== "" && id.length <= 40 && /^[A-Za-z0-9_-]+$/.test(id);
}

/** Tidies a column name: no brackets, braces or slashes (formulas use them), single spaces, at most 100 characters. */
function cleanName(name: string, fallback: string): string {
	// eslint-disable-next-line no-control-regex
	let s = name.replace(/[\u0000-\u001f\u007f{}[\]/]/g, " ").split(/\s+/).filter(Boolean).join(" ");
	if ([...s].length > 100) s = [...s].slice(0, 100).join("").trim();
	return s === "" || s === ID_HEADER || s === CREATED_HEADER ? fallback : s;
}

/**
 * Reads CSV the way Go's encoding/csv does with lazy quotes, which is how
 * Quire reads it: quoted fields may hold commas, quotes and line breaks,
 * and a line with nothing on it is skipped.
 */
export function readCsv(text: string): string[][] {
	const records: string[][] = [];
	let record: string[] = [];
	let field = "";
	let quoted = false;
	let fieldStart = true;
	const endRecord = () => {
		record.push(field);
		if (!(record.length === 1 && record[0] === "")) records.push(record);
		record = [];
		field = "";
		fieldStart = true;
	};
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (quoted) {
			if (c === '"' && text[i + 1] === '"') {
				field += '"';
				i++;
			} else if (c === '"') {
				quoted = false;
			} else {
				field += c;
			}
			continue;
		}
		if (c === '"' && fieldStart) {
			quoted = true;
			fieldStart = false;
		} else if (c === ",") {
			record.push(field);
			field = "";
			fieldStart = true;
		} else if (c === "\n" || c === "\r") {
			if (c === "\r" && text[i + 1] === "\n") i++;
			endRecord();
		} else {
			field += c;
			fieldStart = false;
		}
	}
	if (field !== "" || record.length) endRecord();
	return records;
}

/** Writes one CSV line as Go's encoding/csv writer does, so the file matches what Quire's server writes. */
function csvLine(fields: string[]): string {
	return fields
		.map((f) => {
			const quote = f !== "" && (f === "\\." || /[,"\r\n]/.test(f) || /^\s/.test(f));
			return quote ? `"${f.replace(/"/g, '""')}"` : f;
		})
		.join(",");
}

// --- Reading and writing a database --------------------------------------------

/** A database's file paths, from its page path (with or without .md). */
function filesOf(page: string): { csv: string; schema: string } {
	const base = page.replace(/\.md$/i, "");
	return { csv: `${base}.csv`, schema: `${base}.schema.json` };
}

/** Reads a database's files the way Quire's server does (table.Read), repairing what a hand edit may have broken. */
export function readTable(csvText: string, schemaText: string): Table {
	let schema: Schema;
	let changed = false;
	if (!schemaText.trim()) {
		schema = { version: 1, columns: [{ id: newId("c"), name: "Name", type: "text", width: 240 }], views: [{ id: newId("v"), name: "Table", type: "table" }] };
		changed = true;
	} else {
		try {
			schema = JSON.parse(schemaText) as Schema;
		} catch {
			throw new ApiError(500, "This database's schema file isn't valid JSON.");
		}
	}
	schema.version = Math.max(schema.version ?? 0, 1);
	schema.columns ??= [];
	schema.views ??= [];
	if (repairSchema(schema)) changed = true;

	const rows: Table["rows"] = [];
	const records = readCsv(csvText.replace(/^﻿/, ""));
	if (records.length) {
		const [header, ...lines] = records;
		let idCol = -1;
		let createdCol = -1;
		const used = new Set<string>();
		const cols = header.map((raw, i) => {
			const h = raw.trim();
			if (h === ID_HEADER && idCol < 0) {
				idCol = i;
				return "";
			}
			if (h === CREATED_HEADER && createdCol < 0) {
				createdCol = i;
				return "";
			}
			const c = schema.columns.find((col) => col.name.toLowerCase() === h.toLowerCase());
			if (c && STORED.has(c.type) && !used.has(c.id)) {
				used.add(c.id);
				return c.id;
			}
			// A column in the file that the schema doesn't know: kept as a text column, as Quire does.
			if (schema.columns.length >= MAX_COLUMNS) return "";
			const added: Column = { id: newId("c"), name: uniqueName(schema, cleanName(h, "Column")), type: "text" };
			schema.columns.push(added);
			used.add(added.id);
			changed = true;
			return added.id;
		});
		const seen = new Set<string>();
		for (const line of lines) {
			if (rows.length >= MAX_ROWS) throw new ApiError(413, "This database is too large.");
			const row = { id: "", created: "", cells: {} as Record<string, string> };
			line.forEach((v, i) => {
				if (i === idCol) row.id = v.trim();
				else if (i === createdCol) row.created = v.trim();
				else if (i < cols.length && cols[i] && v !== "") row.cells[cols[i]] = v;
			});
			if (!validId(row.id) || seen.has(row.id)) {
				row.id = newId("r");
				changed = true;
			}
			seen.add(row.id);
			if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(row.created)) row.created = "";
			rows.push(row);
		}
	}
	return { schema, rows, changed };
}

/** Fills in what a hand-edited schema may lack (table.repairSchema). Reports whether it changed anything. */
function repairSchema(schema: Schema): boolean {
	let changed = false;
	const ids = new Set<string>();
	const names = new Set<string>();
	for (const c of schema.columns) {
		if (!validId(c.id) || ids.has(c.id)) {
			c.id = newId("c");
			changed = true;
		}
		if (!KNOWN.has(c.type)) {
			c.type = "text";
			changed = true;
		}
		let n = cleanName(c.name ?? "", "Column");
		while (names.has(n.toLowerCase())) n += " 2";
		if (n !== c.name) {
			c.name = n;
			changed = true;
		}
		ids.add(c.id);
		names.add(n.toLowerCase());
	}
	if (!schema.columns.length) {
		schema.columns.push({ id: newId("c"), name: "Name", type: "text", width: 240 });
		changed = true;
	}
	const primary = schema.columns[0];
	if (!STORED.has(primary.type)) {
		// The first column names the rows, so it holds text.
		primary.type = "text";
		delete primary.formula;
		changed = true;
	}
	if (!schema.views.length) {
		schema.views.push({ id: newId("v"), name: "Table", type: "table" });
		changed = true;
	}
	return changed;
}

function uniqueName(schema: Schema, name: string): string {
	const taken = (n: string) => schema.columns.some((c) => c.name.toLowerCase() === n.toLowerCase());
	if (!taken(name)) return name;
	for (let i = 2; ; i++) if (!taken(`${name} ${i}`)) return `${name} ${i}`;
}

/** The rows as Quire writes them (table.EncodeCSV): id, created, then every stored column by name. */
export function encodeCsv(table: Table): string {
	const stored = table.schema.columns.filter((c) => STORED.has(c.type));
	const lines = [csvLine([ID_HEADER, CREATED_HEADER, ...stored.map((c) => c.name)])];
	for (const r of table.rows) lines.push(csvLine([r.id, r.created, ...stored.map((c) => r.cells[c.id] ?? "")]));
	return lines.join("\n") + "\n";
}

export function encodeSchema(schema: Schema): string {
	return JSON.stringify(schema, null, 2) + "\n";
}

// --- Typed values -----------------------------------------------------------------

/** Reads a number as people type it: "1,234.50", "$12", "-4", "(4)", "15%" (as 0.15) and "1e3". */
export function parseNumber(input: string): number | null {
	let s = input.trim();
	if (!s) return null;
	let neg = false;
	if (s.startsWith("(") && s.endsWith(")")) {
		neg = true;
		s = s.slice(1, -1).trim();
	}
	let pct = false;
	if (s.endsWith("%")) {
		pct = true;
		s = s.slice(0, -1).trim();
	}
	if (s.startsWith("-")) {
		neg = !neg;
		s = s.slice(1).trim();
	} else if (s.startsWith("+")) {
		s = s.slice(1).trim();
	}
	s = s.replace(/^[$€£¥₹]+/, "");
	if (s.startsWith("-")) {
		neg = !neg;
		s = s.slice(1);
	}
	s = s.replace(/[,_]/g, "");
	if (!s || /\s/.test(s) || !/^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) return null;
	let n = Number(s);
	if (!Number.isFinite(n)) return null;
	if (pct) n /= 100;
	return neg ? -n : n;
}

/** Writes a number as Quire stores it: plain digits, no trailing zeros. */
export function formatNumber(n: number): string {
	if (!Number.isFinite(n)) return "#NUM!";
	let r = Math.abs(n) >= 1e21 ? String(n) : n.toFixed(10).replace(/0+$/, "").replace(/\.$/, "");
	if (r === "-0") r = "0";
	return r;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Reads a date (and maybe a time) as people write it, in the forms Quire
 * accepts: 2026-11-20, 2026/11/20, 11/20/2026 (month first), Nov 20, 2026,
 * 20 November 2026, with an optional time. Returns YYYY-MM-DD or
 * YYYY-MM-DDTHH:MM.
 */
export function parseDate(input: string): string | null {
	const s = input.trim();
	const day = (y: number, m: number, d: number) => {
		const t = new Date(Date.UTC(y, m - 1, d));
		return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
	};
	const withTime = (date: string | null, h: number, min: number) => (date && h < 24 && min < 60 ? `${date}T${pad(h)}:${pad(min)}` : null);
	const monthOf = (name: string) => {
		const i = MONTHS.findIndex((m) => m === name.toLowerCase() || (name.length === 3 && m.startsWith(name.toLowerCase())));
		return i < 0 ? 0 : i + 1;
	};
	let m: RegExpExecArray | null;
	if ((m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(s))) return withTime(day(+m[1], +m[2], +m[3]), +m[4], +m[5]);
	if ((m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(s))) return withTime(day(+m[1], +m[2], +m[3]), +m[4], +m[5]);
	if ((m = /^(\d{4})[-/](\d{2})[-/](\d{2})$/.exec(s))) return day(+m[1], +m[2], +m[3]);
	if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s))) return day(+m[3], +m[1], +m[2]);
	if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2})(?:\s?([AP]M))?$/i.exec(s))) {
		let h = +m[4];
		if (m[6]) {
			if (h < 1 || h > 12) return null;
			h = (h % 12) + (m[6].toUpperCase() === "PM" ? 12 : 0);
		}
		return withTime(day(+m[3], +m[1], +m[2]), h, +m[5]);
	}
	if ((m = /^(?:[A-Za-z]{3}, )?([A-Za-z]+) (\d{1,2}),? (\d{4})$/.exec(s))) return monthOf(m[1]) ? day(+m[3], monthOf(m[1]), +m[2]) : null;
	if ((m = /^(\d{1,2}) ([A-Za-z]+) (\d{4})$/.exec(s))) return monthOf(m[2]) ? day(+m[3], monthOf(m[2]), +m[1]) : null;
	return null;
}

/** "today", "tomorrow", "yesterday" and "now", from the device's clock. */
function relativeDate(s: string, now: Date): string | null {
	const at = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
	const shift = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
	switch (s.toLowerCase()) {
		case "today":
			return at(now);
		case "tomorrow":
			return at(shift(1));
		case "yesterday":
			return at(shift(-1));
		case "now":
			return `${at(now)}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
	}
	return null;
}

/** A select option by name, ignoring case, or a new one with the next colour (table.option). */
function option(column: Column, name: string): string {
	const clean = name.replace(/,/g, " ").split(/\s+/).filter(Boolean).join(" ");
	if (clean.length > 200) throw inputError("that option is too long");
	const found = column.options?.find((o) => o.name.toLowerCase() === clean.toLowerCase());
	if (found) return found.name;
	column.options ??= [];
	if (column.options.length >= 500) throw inputError(`the ${column.name} column has too many options`);
	column.options.push({ name: clean, color: OPTION_COLORS[column.options.length % OPTION_COLORS.length] });
	return clean;
}

/**
 * Turns what someone typed into the stored form of a column's value
 * (table.Normalize): numbers without formatting, dates as YYYY-MM-DD or
 * YYYY-MM-DDTHH:MM, checkboxes as "true" or "". Throws an input error for a
 * value that doesn't fit.
 */
export function normalize(column: Column, input: string, now: Date): string {
	if (input.length > MAX_CELL) throw inputError("that's too long for one cell");
	const raw = input.replace(/[\r\n]+$/, "");
	const trimmed = raw.trim();
	if (!trimmed) return "";
	switch (column.type) {
		case "text":
		case "page":
			return raw;
		case "number": {
			let n = parseNumber(trimmed);
			if (n === null) throw inputError(`"${trimmed}" isn't a number`);
			// In a percent column, 15 means 15%, as in a spreadsheet.
			if (column.format === "percent" && !trimmed.endsWith("%")) n /= 100;
			return formatNumber(n);
		}
		case "date": {
			const d = relativeDate(trimmed, now) ?? parseDate(trimmed);
			if (!d) throw inputError(`"${trimmed}" isn't a date`);
			return d;
		}
		case "checkbox": {
			const v = trimmed.toLowerCase();
			if (["true", "yes", "y", "1", "x", "on", "checked", "done", "✓", "✔", "[x]"].includes(v)) return "true";
			if (["false", "no", "n", "0", "off", "unchecked", "[ ]"].includes(v)) return "";
			throw inputError(`"${trimmed}" isn't yes or no`);
		}
		case "select":
			return option(column, trimmed);
		case "multi": {
			const out: string[] = [];
			for (const part of trimmed.split(",")) {
				const p = part.trim();
				if (!p) continue;
				const o = option(column, p);
				if (!out.includes(o)) out.push(o);
			}
			return out.join(", ");
		}
		case "url": {
			const u = trimmed.includes("://") || trimmed.startsWith("mailto:") ? trimmed : `https://${trimmed}`;
			try {
				const parsed = new URL(u);
				if (!["http:", "https:", "mailto:"].includes(parsed.protocol) || (parsed.protocol !== "mailto:" && !parsed.host)) throw new Error();
			} catch {
				throw inputError(`"${trimmed}" isn't a web address`);
			}
			return u;
		}
		case "email":
			if (!/^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/.test(trimmed)) throw inputError(`"${trimmed}" isn't an email address`);
			return trimmed;
		case "phone": {
			if (/[^0-9 +\-().ext]/.test(trimmed) || (trimmed.match(/\d/g)?.length ?? 0) < 3) throw inputError(`"${trimmed}" isn't a phone number`);
			return trimmed;
		}
		case "relation": {
			const ids: string[] = [];
			for (const id of trimmed.split(/[,\s]+/).filter(Boolean)) {
				if (!validId(id)) throw inputError("that link to another row isn't valid");
				if (!ids.includes(id)) ids.push(id);
			}
			return ids.join(",");
		}
		case "file": {
			const paths: string[] = [];
			for (const p of trimmed.split("\n").map((x) => x.trim())) if (p && !paths.includes(p)) paths.push(p);
			return paths.join("\n");
		}
	}
	throw inputError(`the ${column.name} column is worked out, not typed in`);
}

/** Stores typed values on a row; returns the problems with cells it couldn't take, by column id (applyCells). */
function applyCells(schema: Schema, row: Table["rows"][number], cells: Record<string, string>, now: Date): Record<string, string> | null {
	let bad: Record<string, string> | null = null;
	for (const [id, raw] of Object.entries(cells ?? {})) {
		const c = schema.columns.find((col) => col.id === id);
		if (!c || !STORED.has(c.type)) continue;
		try {
			const v = normalize(c, raw, now);
			if (v === "") delete row.cells[id];
			else row.cells[id] = v;
		} catch (e) {
			(bad ??= {})[id] = e instanceof Error ? e.message : String(e);
		}
	}
	return bad;
}

function firstProblem(schema: Schema, bad: Record<string, string>): string {
	const c = schema.columns.find((col) => bad[col.id]);
	return c ? `${c.name}: ${bad[c.id].charAt(0).toLowerCase()}${bad[c.id].slice(1)}` : "A value doesn't fit its column";
}

/** Formulas that name a renamed column follow it: {Old} and [Old] become the new name. */
function renameInFormula(formula: string, from: string, to: string): string {
	const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return formula.replace(new RegExp(`\\{\\s*${escaped}\\s*\\}`, "gi"), `{${to}}`).replace(new RegExp(`\\[\\s*${escaped}\\s*\\]`, "gi"), `[${to}]`);
}

/**
 * Takes a new schema (table.ApplySchema): checks it, carries renames into
 * formulas, converts the values of columns whose type changed (keeping
 * values that don't fit, so trying a type and going back loses nothing),
 * clears removed columns, and drops view settings that name them.
 */
export function applySchema(table: Table, next: Schema, now: Date): void {
	if (!next.columns?.length) throw inputError("a database needs at least one column");
	if (next.columns.length > MAX_COLUMNS) throw inputError(`a database can have at most ${MAX_COLUMNS} columns`);
	const old = new Map(table.schema.columns.map((c) => [c.id, c]));
	const ids = new Set<string>();
	const names = new Set<string>();
	next.columns.forEach((c, i) => {
		if (!c.id) c.id = newId("c");
		if (!validId(c.id) || ids.has(c.id)) throw inputError("two columns have the same id");
		ids.add(c.id);
		c.name = cleanName(c.name ?? "", "");
		if (!c.name) throw inputError("every column needs a name");
		if (names.has(c.name.toLowerCase())) throw inputError(`there are two columns called "${c.name}"`);
		names.add(c.name.toLowerCase());
		if (!KNOWN.has(c.type)) throw inputError(`"${c.type}" isn't a column type`);
		if (i === 0 && c.type !== "text") throw inputError("the first column names each row, so it holds text");
		if (c.width !== undefined && (c.width < 0 || c.width > 2000)) delete c.width;
		if (c.type !== "formula") delete c.formula;
		if (c.type !== "select" && c.type !== "multi") delete c.options;
		if (c.options) {
			const seen = new Set<string>();
			c.options = c.options
				.map((o) => ({ ...o, name: o.name.replace(/,/g, " ").split(/\s+/).filter(Boolean).join(" ") }))
				.filter((o) => o.name && !seen.has(o.name.toLowerCase()) && seen.add(o.name.toLowerCase()));
		}
	});

	for (const c of next.columns) {
		const was = old.get(c.id);
		if (was && was.name !== c.name) for (const f of next.columns) if (f.formula) f.formula = renameInFormula(f.formula, was.name, c.name);
	}

	for (const c of next.columns) {
		const was = old.get(c.id);
		if (!was) continue;
		if (!STORED.has(c.type)) {
			for (const r of table.rows) delete r.cells[c.id];
		} else if (was.type !== c.type || (c.type === "number" && was.format !== c.format)) {
			for (const r of table.rows) {
				const raw = r.cells[c.id];
				if (raw === undefined) continue;
				// A number keeps its stored value when only its format changes.
				if (was.type === "number" && c.type === "number") continue;
				// Text can't become links to rows, and links mean nothing as text.
				if ((was.type === "relation") !== (c.type === "relation")) {
					delete r.cells[c.id];
					continue;
				}
				try {
					const v = normalize(c, raw, now);
					if (v === "") delete r.cells[c.id];
					else r.cells[c.id] = v;
				} catch {
					// Kept as it was.
				}
			}
		}
	}
	for (const id of old.keys()) if (!ids.has(id)) for (const r of table.rows) delete r.cells[id];

	cleanReferences(next);
	next.version = Math.max(next.version ?? 0, 1);
	table.schema = next;
}

/** Drops view and form settings that name columns that no longer exist (table.cleanReferences). */
function cleanReferences(schema: Schema): void {
	const has = (id?: string) => !!id && schema.columns.some((c) => c.id === id);
	if (!schema.views?.length) schema.views = [{ id: newId("v"), name: "Table", type: "table" }];
	const viewIds = new Set<string>();
	for (const v of schema.views as View[]) {
		if (!validId(v.id) || viewIds.has(v.id)) v.id = newId("v");
		viewIds.add(v.id);
		if (!VIEW_TYPES.has(v.type)) v.type = "table";
		v.name = (v.name ?? "").trim() || v.type.charAt(0).toUpperCase() + v.type.slice(1);
		if (v.filters) v.filters = v.filters.filter((f) => has(f.column));
		if (v.sorts) v.sorts = v.sorts.filter((s) => has(s.column));
		if (v.hidden) v.hidden = v.hidden.filter(has);
		// Quire's server leaves empty lists out of the file (Go's omitempty); so does this.
		if (!v.filters?.length) delete v.filters;
		if (!v.sorts?.length) delete v.sorts;
		if (!v.hidden?.length) delete v.hidden;
		if (v.groupBy && !has(v.groupBy)) delete v.groupBy;
		if (v.dateColumn && !has(v.dateColumn)) delete v.dateColumn;
		if (v.endColumn && !has(v.endColumn)) delete v.endColumn;
		if (v.summaries) for (const id of Object.keys(v.summaries)) if (!has(id)) delete v.summaries[id];
		if (v.summaries && !Object.keys(v.summaries).length) delete v.summaries;
		if (v.chart && !has(v.chart.x)) delete v.chart;
		if (v.chart?.y && !has(v.chart.y)) delete v.chart.y;
	}
	const formIds = new Set<string>();
	for (const f of schema.forms ?? []) {
		if (!validId(f.id) || formIds.has(f.id)) f.id = newId("f");
		formIds.add(f.id);
		f.name = (f.name ?? "").trim() || "Form";
		const seen = new Set<string>();
		f.fields = (f.fields ?? []).filter((ff) => {
			const c = schema.columns.find((col) => col.id === ff.column);
			const keep = !!c && STORED.has(c.type) && c.type !== "relation" && !seen.has(ff.column);
			seen.add(ff.column);
			return keep;
		});
	}
}

// --- The API ------------------------------------------------------------------------

/** The part of a table URL after the page: "rows", "rows/delete", "schema" and so on. */
const ACTIONS = ["rows/delete", "rows/move", "rows", "schema", "preview", "history", "restore", "import", "export"];

/** Splits "/api/tables/Work/Budget.md/rows" into the page and the action. */
function parseTableUrl(url: string): { page: string; action: string } | null {
	const m = /^\/api\/tables\/(.+)$/.exec(url.split("?")[0]);
	if (!m) return null;
	const rest = m[1].split("/").map(decodeURIComponent).join("/");
	for (const action of ACTIONS) if (rest.endsWith(`/${action}`)) return { page: rest.slice(0, -action.length - 1), action };
	if (rest.startsWith("forms/") || rest.includes("/forms/")) return { page: rest.slice(0, rest.indexOf("/forms/")), action: "forms" };
	return { page: rest, action: "" };
}

export class LocalTables {
	constructor(
		private readonly files: TableFiles,
		private readonly now: () => Date = () => new Date(),
	) {}

	/** Answers one of Quire's database calls from the vault's files. */
	async request(method: string, url: string, body?: unknown): Promise<unknown> {
		const path = url.split("?")[0];
		if (path === "/api/tables" && method === "GET") return this.list();
		if (path === "/api/formulas/functions") return [];
		if (path === "/api/form-links" && method === "GET") return [];
		const target = parseTableUrl(url);
		if (!target) throw new ApiError(501, NO_SERVER);
		const { page, action } = target;
		const req = (body ?? {}) as Record<string, unknown>;
		if (method === "GET" && action === "") return this.data(page, await this.load(page));
		if (method === "GET" && action === "history") return [];
		if (method === "PUT" && action === "schema") return this.saveSchema(page, req.schema as Schema, String(req.baseRev ?? ""));
		if (method === "POST" && action === "rows") return this.addRows(page, (req.rows as { cells: Record<string, string> }[]) ?? [], String(req.before ?? ""));
		if (method === "PATCH" && action === "rows") return this.updateRows(page, (req.rows as { id: string; cells: Record<string, string> }[]) ?? []);
		if (method === "POST" && action === "rows/delete") return this.mutate(page, (t) => void (t.rows = t.rows.filter((r) => !(req.ids as string[]).includes(r.id))));
		if (method === "POST" && action === "rows/move") return this.moveRows(page, (req.ids as string[]) ?? [], String(req.before ?? ""));
		throw new ApiError(501, NO_SERVER);
	}

	private async load(page: string): Promise<Table> {
		const f = filesOf(page);
		const schemaText = await this.files.read(f.schema);
		if (schemaText === null) throw new ApiError(404, "This database's columns (its .schema.json file) aren't in this vault.");
		return readTable((await this.files.read(f.csv)) ?? "", schemaText);
	}

	private async save(page: string, table: Table): Promise<void> {
		const f = filesOf(page);
		await this.files.write(f.schema, encodeSchema(table.schema));
		await this.files.write(f.csv, encodeCsv(table));
	}

	/** Reads, changes and writes a database, and answers with the result, as the server's mutateTable does. */
	private async mutate(page: string, change: (t: Table) => void): Promise<TableData> {
		const table = await this.load(page);
		change(table);
		await this.save(page, table);
		return this.data(page, table);
	}

	private async saveSchema(page: string, schema: Schema, baseRev: string): Promise<TableData> {
		const table = await this.load(page);
		if (baseRev) {
			const current = await this.data(page, table);
			if (current.rev !== baseRev) throw new ApiError(409, "This database changed somewhere else", { table: current });
		}
		applySchema(table, structuredClone(schema), this.now());
		await this.save(page, table);
		return this.data(page, table);
	}

	private addRows(page: string, input: { cells: Record<string, string> }[], before: string): Promise<TableData> {
		const rows = input.length ? input : [{ cells: {} }];
		return this.mutate(page, (t) => {
			if (t.rows.length + rows.length > MAX_ROWS) throw new ApiError(413, "This database is too large.");
			const added = rows.map((r) => {
				const row = { id: newId("r"), created: new Date().toISOString().replace(/\.\d+Z$/, "Z"), cells: {} as Record<string, string> };
				const bad = applyCells(t.schema, row, r.cells, this.now());
				// One new row must fit; in a paste of many, what fits is kept.
				if (bad && rows.length === 1) throw inputError(firstProblem(t.schema, bad));
				return row;
			});
			const at = t.rows.findIndex((r) => r.id === before);
			t.rows.splice(at < 0 ? t.rows.length : at, 0, ...added);
		});
	}

	private updateRows(page: string, input: { id: string; cells: Record<string, string> }[]): Promise<TableData> {
		return this.mutate(page, (t) => {
			const single = input.length === 1 && Object.keys(input[0].cells ?? {}).length === 1;
			for (const change of input) {
				const row = t.rows.find((r) => r.id === change.id);
				if (!row) continue; // deleted elsewhere
				const bad = applyCells(t.schema, row, change.cells, this.now());
				if (bad && single) throw inputError(firstProblem(t.schema, bad));
			}
		});
	}

	private moveRows(page: string, ids: string[], before: string): Promise<TableData> {
		return this.mutate(page, (t) => {
			const moving = ids.map((id) => t.rows.find((r) => r.id === id)).filter((r, i, all): r is Table["rows"][number] => !!r && all.indexOf(r) === i);
			t.rows = t.rows.filter((r) => !ids.includes(r.id));
			const at = t.rows.findIndex((r) => r.id === before);
			t.rows.splice(at < 0 ? t.rows.length : at, 0, ...moving);
		});
	}

	/** Every database, for relation pickers (GET /api/tables). */
	private async list(): Promise<TableInfo[]> {
		const out: TableInfo[] = [];
		for (const db of await this.files.databases()) {
			try {
				const t = await this.load(db.path);
				out.push({ path: db.path, title: db.title, columns: t.schema.columns.map((c) => ({ id: c.id, name: c.name, type: c.type })), rows: t.rows.length });
			} catch {
				// A database whose files aren't here isn't offered.
			}
		}
		return out;
	}

	/**
	 * A database as the server answers it. Without Quire's formula engine,
	 * formula and rollup columns carry an explanation instead of values;
	 * "created" columns and the titles of linked rows are filled in here.
	 */
	private async data(page: string, table: Table): Promise<TableData> {
		const f = filesOf(page);
		const values: Record<string, Record<string, FormulaValue>> = {};
		const errors: Record<string, string> = {};
		const related: Record<string, Record<string, string>> = {};
		const targets: Record<string, string> = {};
		for (const c of table.schema.columns) {
			if (c.type === "formula" || c.type === "rollup") errors[c.id] = "Formulas are worked out by a Quire server.";
			if (c.type === "created") {
				for (const r of table.rows) {
					if (!r.created) continue;
					const d = new Date(r.created);
					(values[r.id] ??= {})[c.id] = { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}` };
				}
			}
			if (c.type === "relation" && c.target) {
				targets[c.id] = c.target;
				const titles: Record<string, string> = {};
				try {
					const other = c.target === page ? table : await this.load(c.target);
					const primary = other.schema.columns[0]?.id;
					for (const r of other.rows) titles[r.id] = (primary && r.cells[primary]) || "Untitled";
				} catch {
					// The linked database isn't here; its rows show as missing.
				}
				related[c.id] = titles;
			}
		}
		const tableRev = await rev(`${encodeSchema(table.schema)}\u0000${encodeCsv(table)}`);
		return { path: f.csv.replace(/\.csv$/, ".md"), rev: tableRev, schema: table.schema, rows: table.rows, values, errors, related, targets };
	}
}
