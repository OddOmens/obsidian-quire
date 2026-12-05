// Stands in for Quire's web-app API module (frontend/src/lib/api.ts) inside
// Obsidian. The types are Quire's own, copied as they are; the two calls the
// editor makes (fetching a page to embed, and working out formulas) are
// answered by the plugin through setEditorBridge.

export type NoteMeta = {
  path: string
  title: string
  folder: string
  mtime: number
  size: number
  rev: string
  words: number
  excerpt: string
  tags: string[]
  /** "database" for a page with rows and columns. */
  kind?: "database"
}

export type Backlink = { path: string; title: string; context: string }
export type Outgoing = { target: string; path?: string }
/** Something on a page that looks like a secret. Never includes the value. */
export type SecretWarning = { kind: string; label: string; line: number; preview: string }

export type Note = NoteMeta & {
  content: string
  backlinks: Backlink[]
  outgoing: Outgoing[]
  virtual?: boolean
  warnings?: SecretWarning[]
}

export type Space = {
  name: string
  description: string
  color: string
  /** A Lucide icon name; absent shows the initials. */
  icon?: string
  /** The heading it's under in the space menu, if any. */
  section?: string
  pages: number
  updated: number
}
/** A heading in the space menu and the spaces under it, in order. */
export type SpaceSection = { name: string; spaces: string[] }
export type SpaceDetails = Space & {
  folder: string
  topLevel: number
  nested: number
  words: number
  size: number
  files: number
  created: number
  shared: number
  links: number
  tags: { tag: string; count: number }[]
}
export type BackupStatus = {
  running: boolean
  lastRun: number
  lastSuccess: number
  lastError: string
  files: number
  uploaded: number
  deleted: number
  bytes: number
  /** The saved Coffer app password couldn't be unlocked; backups wait until it's entered again. */
  needsPassword?: boolean
}
export type BackupSettings = { configured: boolean; url?: string; username?: string; folder?: string; hours?: number; status: BackupStatus }
export type BackupInput = { url: string; username: string; password: string; folder: string; hours: number }
/** order: each folder's custom page order (page names); others follow alphabetically. */
export type Tree = { notes: NoteMeta[]; folders: string[]; order?: Record<string, string[]> }
export type Hit = { path: string; title: string; folder: string; snippet: string }
export type Tag = { tag: string; count: number }
export type Graph = {
  nodes: { path: string; title: string; folder: string; links: number }[]
  edges: { source: string; target: string }[]
}
/** An open to-do ("- [ ] …"); line is 1-based in the page as of rev. */
export type Task = {
  path: string
  title: string
  rev: string
  line: number
  text: string
  heading: string
  depth: number
  /** The day of the task's date chip (@2026-11-20), as 2026-11-20. */
  due?: string
}
/** A [[link]] target no page answers to, and the pages that use it. */
export type MissingLink = { target: string; pages: Backlink[] }
/** Something the owner should look at, like backups that aren't running. `section` is the settings section that fixes it. */
export type HealthWarning = { id: string; message: string; section?: string }
export type Session = { authenticated: boolean; setupRequired: boolean; name?: string; version: string; warnings?: HealthWarning[] }
export type Account = { name: string; twoFactor: boolean; recoveryCodes: number; created: number; passwordSet: number; fullWidth: boolean }
export type Device = { id: string; device: string; ip: string; userAgent: string; created: number; lastSeen: number; current: boolean }
export type Revision = { id: number; path: string; created: number; updated: number; source: string; size: number; content?: string }
export type TrashItem = { id: string; path: string; kind: "page" | "space" | "attachment"; deletedAt: number; pages: number }
/** A file in attachments/: the pages that use it, and pages in the trash that do. history: unused, but an old version of a page mentions it. */
export type Attachment = { path: string; size: number; mtime: number; pages: string[]; trashed: string[]; history?: boolean }
/** A page with history but no file: deleted or moved outside Quire. latest: its newest version's revision id. */
export type DeletedPage = { path: string; updated: number; versions: number; latest: number }
export type Share = { token: string; path: string; created: number }
export type PublicPage = { title: string; content: string; updated: number }
/** What an import brought in. renamed: pages that got a number because their name was taken. */
export type ImportSummary = {
  space: string
  pages: number
  attachments: number
  firstPage?: string
  renamed: { from: string; to: string }[]
  skipped: { path: string; reason: string }[]
}

// ── Databases ──

export type ColumnType =
  | "text"
  | "number"
  | "select"
  | "multi"
  | "date"
  | "checkbox"
  | "url"
  | "email"
  | "phone"
  | "page"
  | "relation"
  | "file"
  | "formula"
  | "rollup"
  | "created"
export type SelectOption = { name: string; color?: string }
export type NumberFormat = "number" | "currency" | "percent"
export type Column = {
  id: string
  name: string
  type: ColumnType
  width?: number
  description?: string
  /** Numbers: number, currency, percent. Dates: "datetime" shows the time. Formulas and rollups also: date, text, checkbox. */
  format?: string
  decimals?: number
  currency?: string
  options?: SelectOption[]
  formula?: string
  /** Relation: the page path of the database it links to. */
  target?: string
  /** Rollup: the relation column, the column to read in the linked rows, and how to combine them. */
  relation?: string
  field?: string
  aggregate?: string
}
export type ViewFilter = { column: string; op: string; value?: string }
export type ViewSort = { column: string; desc?: boolean }
export type ChartConfig = { kind: "bar" | "line" | "pie"; x: string; y?: string; aggregate?: string }
export type ViewType = "table" | "board" | "calendar" | "chart" | "gallery"
export type View = {
  id: string
  name: string
  type: ViewType
  filters?: ViewFilter[]
  match?: "any" | "all"
  sorts?: ViewSort[]
  hidden?: string[]
  groupBy?: string
  dateColumn?: string
  endColumn?: string
  /** Column id to the total shown under it: sum, avg, min, max, count, filled, empty, unique, checked, percent. */
  summaries?: Record<string, string>
  chart?: ChartConfig
  wrap?: boolean
}
export type FormField = { column: string; label?: string; help?: string; required?: boolean }
export type Form = {
  id: string
  name: string
  title?: string
  description?: string
  fields: FormField[]
  submit?: string
  thanks?: string
  defaults?: Record<string, string>
  closed?: boolean
  limit?: number
}
export type Schema = { version: number; columns: Column[]; views: View[]; forms?: Form[] }
export type Row = { id: string; created: string; cells: Record<string, string> }
/** A worked-out value: dates come as {date}, errors as {error, message}. */
export type FormulaValue = null | number | string | boolean | { date: string } | { error: string; message: string } | FormulaValue[]
export type TableData = {
  path: string
  rev: string
  schema: Schema
  rows: Row[]
  /** Computed columns: row id, then column id. */
  values: Record<string, Record<string, FormulaValue>>
  errors: Record<string, string>
  /** Titles of linked rows: relation column id, then row id. */
  related: Record<string, Record<string, string>>
  targets: Record<string, string>
}
export type TableInfo = { path: string; title: string; columns: { id: string; name: string; type: ColumnType }[]; rows: number }
export type CalendarEvent = {
  path: string
  /** The title of the database a row is in, or of the page a dated line is on. */
  table: string
  /** Empty for a line of a page. */
  row: string
  title: string
  start: string
  end?: string
  color?: string
  label?: string
  done?: boolean
  /** Unset for a database row; "task" for a dated to-do on a page, "date" for another dated line. */
  kind?: "task" | "date"
  /** Where on its page a task or date is: its line in the file and the heading above it. */
  line?: number
  heading?: string
}
export type FormLink = { token: string; path: string; form: string; created: number; responses: number }
export type FormulaFunction = { name: string; help: string }
export type FormulaResult = { value: FormulaValue; error?: string }
export type FormulaPreview = { error?: string; values: { row: string; title: string; value: FormulaValue }[] }
export type TableTemplate = "" | "tracker" | "calendar" | "budget"

export type LinkPreview = { title?: string; description?: string; site?: string; image?: string; icon?: string }

/** An answer from Quire's server (or the plugin standing in for it) that isn't a success. */
export class ApiError extends Error {
  status: number
  body: Record<string, unknown>
  constructor(status: number, message: string, body: Record<string, unknown> = {}) {
    super(message)
    this.status = status
    this.body = body
  }
}

/** What the plugin provides to the editor. Set once when the plugin loads. */
export interface EditorBridge {
  /** A page's current content, for embedded pages ("![[Page]]"). */
  note: (path: string) => Promise<Note>
  /** Works out {{ formulas }} on a page; rejects when there's no Quire server to ask. */
  evalFormulas: (path: string, formulas: string[]) => Promise<FormulaResult[]>
  /** Opens a database page in the plugin's database view. */
  openDatabase: (path: string) => void
  /**
   * One of Quire's database calls (GET /api/tables/…, PATCH …/rows and so on).
   * The plugin passes it to the Quire server, or answers it from the vault's
   * files without one. Failures are ApiErrors.
   */
  request: <T>(method: string, url: string, body?: unknown) => Promise<T>
  /** Saves a file to attachments/, as Quire's upload does. */
  upload: (file: File) => Promise<{ path: string; kind: "image" | "video" | "file"; name: string }>
  /** The address the editor loads an attachment from. */
  fileUrl: (path: string) => string
  /** The Quire server's address, for links to Quire's own pages (public forms); null without a server. */
  serverUrl: () => string | null
  /** Follows a [[link]] from a page. */
  openLink: (target: string, from: string) => void
  /**
   * Shows a short message, as Quire's toasts do, with an optional button
   * (like "Undo"). `sticky` keeps it up until hidden. Returns a way to hide it.
   */
  notify: (message: string, options: { kind: "error" | "warning" | "success" | "info"; action?: { label: string; onClick: () => void }; sticky?: boolean }) => { hide: () => void }
  /** Saves a database's rows as a CSV file the person picks. */
  exportTable: (path: string) => void
}

let current: EditorBridge | null = null

export function setEditorBridge(b: EditorBridge): void {
  current = b
}

/** The plugin's side of the editor, once connected. */
export function bridge(): EditorBridge | null {
  return current
}

function need(): EditorBridge {
  if (!current) throw new Error("The Quire editor isn't connected to the plugin yet.")
  return current
}

/** Encodes each segment of a vault path for use in a URL. */
export const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/")

function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  return need().request<T>(method, url, body)
}

/** The parts of Quire's api object the editor and its database component use, with Quire's signatures. */
export const api = {
  note: (path: string) => need().note(path),
  evalFormulas: (path: string, formulas: string[]) => need().evalFormulas(path, formulas),
  upload: (file: File) => need().upload(file),

  tables: () => request<TableInfo[]>("GET", "/api/tables"),
  table: (path: string) => request<TableData>("GET", tableUrl(path)),
  saveSchema: (path: string, schema: Schema, baseRev?: string) => request<TableData>("PUT", tableUrl(path, "schema"), { schema, baseRev: baseRev ?? "" }),
  /** Adds rows before the row `before`, or last. Cells are keyed by column id, as typed. */
  addRows: (path: string, rows: { cells: Record<string, string> }[], before = "") => request<TableData>("POST", tableUrl(path, "rows"), { rows, before }),
  updateRows: (path: string, rows: { id: string; cells: Record<string, string> }[]) => request<TableData>("PATCH", tableUrl(path, "rows"), { rows }),
  deleteRows: (path: string, ids: string[]) => request<TableData>("POST", tableUrl(path, "rows/delete"), { ids }),
  moveRows: (path: string, ids: string[], before = "") => request<TableData>("POST", tableUrl(path, "rows/move"), { ids, before }),
  previewFormula: (path: string, formula: string, column = "") => request<FormulaPreview>("POST", tableUrl(path, "preview"), { formula, column }),
  importRows: (path: string, file: File) => {
    const fd = new FormData()
    fd.append("file", file)
    return request<TableData>("POST", tableUrl(path, "import"), fd)
  },
  tableHistory: (path: string) => request<Revision[]>("GET", tableUrl(path, "history")),
  restoreTable: (path: string, revision: number) => request<TableData>("POST", tableUrl(path, "restore"), { revision }),
  /** A page's earlier version, by id, for a database's data history. */
  revision: (id: number) => request<Revision>("GET", `/api/revisions/${id}`),
  functions: () => request<FormulaFunction[]>("GET", "/api/formulas/functions"),
  formLinks: (path?: string) => request<FormLink[]>("GET", `/api/form-links${path ? `?path=${encodeURIComponent(path)}` : ""}`),
  createFormLink: (path: string, form: string) => request<FormLink>("POST", "/api/form-links", { path, form }),
  deleteFormLink: (token: string) => request<void>("DELETE", `/api/form-links/${encodeURIComponent(token)}`),
}

export const tableUrl = (path: string, action = "") => `/api/tables/${encodePath(path)}${action ? `/${action}` : ""}`
export const publicFormUrl = (token: string) => `${need().serverUrl() ?? ""}/f/${token}`
export const fileUrl = (p: string) => need().fileUrl(p)
/** Obsidian: "Download as CSV" saves through the plugin rather than following a link to the server. */
export const downloadTable = (path: string) => need().exportTable(path)
