// The Quire plugin: two-way sync with a Quire server, and a Quire-style way
// of organising the vault (spaces, pages with sub-pages, tasks, databases).

import { MarkdownView, Notice, WorkspaceLeaf as ObsidianLeaf, Platform, Plugin, requestUrl, TAbstractFile, TFile, TFolder, normalizePath, type Menu, type WorkspaceLeaf } from "obsidian";
import { QuireClient, QuireError, UnreachableError, type Transport } from "./api/client";
import { liveEventsSupported, openEventStream } from "./api/events";
import { DebugLog } from "./debug-log";
import { AdapterBaseStore, ObsidianLocalStore, OwnWrites } from "./obsidian-local";
import { CALENDAR_VIEW, QuireCalendarView } from "./organizer/calendar";
import { GRAPH_VIEW, QuireGraphView } from "./organizer/graph";
import { DATABASE_VIEW, QuireDatabaseView } from "./organizer/database";
import { OVERVIEW_VIEW, QuireOverviewView } from "./organizer/overview";
import { PAGE_PANEL_VIEW, QuirePagePanelView } from "./organizer/page-panel";
import { countPages, PageModel, UNORGANIZED_SPACE } from "./organizer/pages";
import { promptMove, promptNewPage } from "./organizer/prompts";
import { QuireSearchModal } from "./organizer/search";
import { QuireSidebarView, SIDEBAR_VIEW } from "./organizer/sidebar";
import { QuireTasksView, TASKS_VIEW } from "./organizer/tasks";
import { isAttachment, isMarkdown, isSyncablePage, parentOf, PathMap, spaceOf, stripMd } from "./paths";
import { QuireSlashMenu } from "./editor/slash-menu";
import { refreshTables } from "./editor/block-page";
import { BLOCK_VIEW, QuireBlockView } from "./editor/block-view";
import { setEditorBridge } from "@/lib/api";
import { createEditorBridge } from "./editor/editor-bridge";
import { around } from "monkey-around";
import { quireLinkProcessor } from "./render/links";
import { quireToggleProcessor } from "./render/toggles";
import { dateHighlighter, quirePostProcessor } from "./render/quire-syntax";
import { DEFAULT_SETTINGS, defaultDeviceName, loadSettings, QuireSettingTab, type QuireSettings } from "./settings";
import { FilesBackend, ServerBackend, type Backend } from "./backend";
import { setAvatarStyle } from "./organizer/sidebar";
import { LargeDeleteError, SyncEngine, type SyncReport } from "./sync/engine";
import { emptyState, loadState, type SyncState } from "./sync/state";
import { ConfirmModal, ConflictsModal, DeleteSpaceModal } from "./ui/modals";
import { HistoryModal, ShareModal, SpaceSettingsModal, TrashModal } from "./ui/quire-modals";

/** Obsidian's requestUrl as a Transport: works on mobile and ignores CORS. */
const obsidianTransport: Transport = async (req) => {
	const res = await requestUrl({ url: req.url, method: req.method, headers: req.headers, body: req.body, throw: false });
	let text = "";
	try {
		text = res.text;
	} catch {
		// Binary bodies have no text.
	}
	return { status: res.status, text, arrayBuffer: res.arrayBuffer };
};

type SyncStatus = "idle" | "syncing" | "offline" | "signed-out" | "error";

export default class QuirePlugin extends Plugin {
	override settings: QuireSettings = { ...DEFAULT_SETTINGS };
	state: SyncState = emptyState();
	paths = new PathMap("");
	client!: QuireClient;
	pages!: PageModel;

	private readonly own = new OwnWrites();
	private bases!: AdapterBaseStore;
	private statusEl!: HTMLElement;
	private status: SyncStatus = "idle";
	private statusDetail = "";

	private syncing: Promise<void> | null = null;
	private syncAgain = false;
	/** Above zero while syncing is held back; see withSyncPaused. */
	private syncPaused = 0;
	/** Pages already warned about possible secrets this session, so the notice isn't repeated on every save. */
	private readonly warnedSecrets = new Set<string>();
	/** Whether the notice about pages Quire can't serve was shown this session. */
	private warnedUnsyncable = false;
	private firstSyncDeclined = false;
	private pushTimer: number | null = null;
	private pollTimer: number | null = null;
	private closeEvents: (() => void) | null = null;

	// --- Lifecycle ----------------------------------------------------------------

	/** Diagnostic log in the plugin's folder (debug.log). */
	log!: DebugLog;

	override async onload(): Promise<void> {
		this.log = new DebugLog(this.app, `${this.manifest.dir}/debug.log`, () => this.settings.debugLog);
		this.log.write(`loading Quire ${this.manifest.version} on Obsidian ${(window as unknown as { electron?: unknown }).electron ? "desktop" : "mobile"}`);
		// Errors that escape the plugin's own handling, so they show up in debug.log.
		this.registerDomEvent(window, "unhandledrejection", (e: PromiseRejectionEvent) => this.log.write("unhandled rejection", e.reason));
		this.registerDomEvent(window, "error", (e: ErrorEvent) => this.log.write(`error at ${e.filename}:${e.lineno}`, e.error ?? e.message));
		await this.loadSettings();
		this.paths = new PathMap(this.settings.root);
		this.bases = new AdapterBaseStore(this.app, `${this.manifest.dir}/base`);
		this.state = await this.loadSyncState();

		// A stable id per device, so this device can ignore its own change events.
		let clientId = window.localStorage.getItem("quire-client-id");
		if (!clientId) {
			clientId = `obsidian-${crypto.randomUUID()}`;
			window.localStorage.setItem("quire-client-id", clientId);
		}
		this.client = new QuireClient(obsidianTransport, () => this.settings.serverUrl, () => this.token(), clientId);
		this.pages = new PageModel(this.app, this);

		this.registerView(SIDEBAR_VIEW, (leaf) => new QuireSidebarView(leaf, this));
		this.registerView(TASKS_VIEW, (leaf) => new QuireTasksView(leaf, this));
		this.registerView(DATABASE_VIEW, (leaf) => new QuireDatabaseView(leaf, this));
		this.registerView(OVERVIEW_VIEW, (leaf) => new QuireOverviewView(leaf, this));
		this.registerView(PAGE_PANEL_VIEW, (leaf) => new QuirePagePanelView(leaf, this));
		this.registerView(CALENDAR_VIEW, (leaf) => new QuireCalendarView(leaf, this));
		this.registerView(GRAPH_VIEW, (leaf) => new QuireGraphView(leaf, this));
		this.registerView(BLOCK_VIEW, (leaf) => new QuireBlockView(leaf, this));
		this.connectBlockEditor();
		this.registerMarkdownPostProcessor(quireLinkProcessor(this));
		this.registerMarkdownPostProcessor(quireToggleProcessor(this));
		this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => this.addPageMenuItems(menu, file)));
		// Honour Quire's "width: full" front matter on open pages.
		this.registerEvent(this.app.workspace.on("layout-change", () => this.applyPageWidths()));
		this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.applyPageWidths()));
		this.registerEvent(this.app.metadataCache.on("changed", () => this.applyPageWidths()));
		this.registerEvent(this.app.workspace.on("file-open", (file) => this.openInReadMode(file)));
		this.registerMarkdownPostProcessor(quirePostProcessor(this));
		this.registerEditorExtension(dateHighlighter(this));
		this.registerEditorSuggest(new QuireSlashMenu(this));
		this.addSettingTab(new QuireSettingTab(this.app, this));

		this.statusEl = this.addStatusBarItem();
		this.statusEl.addClass("mod-clickable");
		this.statusEl.onclick = () => (Object.keys(this.state.conflicts).length ? this.openConflicts() : this.syncNow(true));
		this.addRibbonIcon("library", "Open Quire sidebar", () => this.openSidebar());

		this.registerCommands();
		// Catch up when the app comes back to the foreground (mobile especially).
		this.registerDomEvent(document, "visibilitychange", () => {
			if (document.visibilityState === "visible" && this.isSignedIn()) this.scheduleSync(1);
		});

		this.app.workspace.onLayoutReady(async () => {
			// Vault events fire for every file while the vault loads; listen after.
			this.registerVaultEvents();
			await this.backend.refreshMeta().catch((err) => this.log.write("loading Quire's spaces failed", err));
			if (this.settings.openSidebarOnStartup) await this.openSidebar(false);
			if (this.settings.openPagePanelOnStartup) await this.openPagePanel(false);
			this.applyPageWidths();
			if (this.settings.openInReadMode && !this.settings.readModeApplied) {
				this.applyReadModeDefault();
				this.settings.readModeApplied = true;
				await this.saveSettings();
			}
			this.restartBackgroundSync();
			if (this.settings.syncOnStartup && this.isSignedIn()) this.syncNow(true);
			this.updateStatus();
		});
	}

	override onunload(): void {
		document.body.removeClass("quire-obsidian-font");
		this.stopBackgroundSync();
		if (this.pushTimer !== null) window.clearTimeout(this.pushTimer);
	}

	async loadSettings(): Promise<void> {
		this.settings = loadSettings((await this.loadData()) as Partial<QuireSettings> | null);
		this.applyAppearance();
	}

	async saveSettings(): Promise<void> {
		this.applyAppearance();
		await this.saveData(this.settings);
	}

	/** Settings that change how things look everywhere: space icons and the block editor's fonts. */
	private applyAppearance(): void {
		setAvatarStyle(this.settings.spaceIcons);
		document.body.toggleClass("quire-obsidian-font", this.settings.editorFont === "obsidian");
	}

	private get statePath(): string {
		return `${this.manifest.dir}/sync-state.json`;
	}

	private async loadSyncState(): Promise<SyncState> {
		try {
			const adapter = this.app.vault.adapter;
			if (!(await adapter.exists(this.statePath))) return emptyState(this.settings.serverUrl, this.settings.root);
			const state = loadState(JSON.parse(await adapter.read(this.statePath)) as Partial<SyncState>);
			// Memory of another server or folder doesn't apply here.
			if (state.server !== this.settings.serverUrl || state.root !== this.settings.root) {
				return emptyState(this.settings.serverUrl, this.settings.root);
			}
			return state;
		} catch (err) {
			console.error("Quire: couldn't read the sync state; starting afresh", err);
			return emptyState(this.settings.serverUrl, this.settings.root);
		}
	}

	private async saveSyncState(): Promise<void> {
		await this.app.vault.adapter.write(this.statePath, JSON.stringify(this.state));
	}

	// --- Signing in ---------------------------------------------------------------

	private token(): string | null {
		if (!this.settings.tokenSecretId) return null;
		return this.app.secretStorage.getSecret(this.settings.tokenSecretId);
	}

	/** Signed in to a Quire server, and syncing with it (not in local-only mode). */
	isSignedIn(): boolean {
		return this.settings.syncMode === "server" && !!this.settings.serverUrl && !!this.token();
	}

	async signIn(password: string, code: string): Promise<void> {
		const token = await this.client.login(password, code, this.settings.deviceName || defaultDeviceName());
		if (!this.settings.tokenSecretId) {
			this.settings.tokenSecretId = `quire-token-${crypto.randomUUID().slice(0, 8)}`;
		}
		this.app.secretStorage.setSecret(this.settings.tokenSecretId, token);
		await this.saveSettings();
		this.restartBackgroundSync();
		this.syncNow(true);
	}

	async signOut(): Promise<void> {
		try {
			await this.client.logout();
		} catch {
			// Already signed out, or offline: forgetting the token is what matters.
		}
		if (this.settings.tokenSecretId) this.app.secretStorage.setSecret(this.settings.tokenSecretId, "");
		this.stopBackgroundSync();
		this.setStatus("signed-out");
	}

	/** The server or the Quire folder changed: start sync memory afresh. */
	async serverOrFolderChanged(): Promise<void> {
		if (this.state.server !== this.settings.serverUrl && this.token()) await this.signOut();
		this.paths = new PathMap(this.settings.root);
		this.state = emptyState(this.settings.serverUrl, this.settings.root);
		await this.bases.clear();
		await this.saveSyncState();
		await this.saveSettings();
		this.refreshViews();
	}

	// --- Syncing ------------------------------------------------------------------

	/** A sync engine over the current settings and state. */
	engine(): SyncEngine {
		const local = new ObsidianLocalStore(this.app, this.paths, this.own);
		return new SyncEngine(this.client, local, this.bases, this.state, () => this.saveSyncState());
	}

	/** Syncs now, or right after the sync already running. */
	syncNow(full = false, allowLargeDelete = false): void {
		if (this.settings.syncMode !== "server") return;
		if (!this.isSignedIn()) {
			this.setStatus("signed-out");
			return;
		}
		if (this.syncing || this.syncPaused > 0) {
			this.syncAgain = true;
			return;
		}
		this.syncing = this.runSync(full, allowLargeDelete).finally(() => {
			this.syncing = null;
			if (this.syncAgain) {
				this.syncAgain = false;
				this.syncNow();
			}
		});
	}

	/**
	 * Runs `fn` with no sync running: waits for the current one to finish
	 * and holds back new ones until `fn` is done. For changes made in several
	 * steps (such as moving a space's pages out, then deleting it) that a
	 * sync must not see half-done. A sync asked for meanwhile runs after.
	 */
	async withSyncPaused<T>(fn: () => Promise<T>): Promise<T> {
		this.syncPaused++;
		try {
			if (this.syncing) await this.syncing;
			return await fn();
		} finally {
			this.syncPaused--;
			if (this.syncPaused === 0 && this.syncAgain) {
				this.syncAgain = false;
				this.syncNow();
			}
		}
	}

	/** Syncs a few seconds after the last local edit. */
	scheduleSync(delaySeconds = this.settings.pushDelaySeconds): void {
		if (this.pushTimer !== null) window.clearTimeout(this.pushTimer);
		this.pushTimer = window.setTimeout(() => {
			this.pushTimer = null;
			this.syncNow();
		}, delaySeconds * 1000);
	}

	private async runSync(full: boolean, allowLargeDelete: boolean): Promise<void> {
		this.setStatus("syncing");
		let report: SyncReport;
		try {
			if (!this.state.lastSync) {
				// Once declined, only a sync the person starts asks again, not background ones.
				if (this.firstSyncDeclined && !full) {
					this.setStatus("error", "First sync not started");
					return;
				}
				this.firstSyncDeclined = !(await this.confirmFirstSync());
				if (this.firstSyncDeclined) {
					this.setStatus("error", "First sync not started");
					return;
				}
			}
			report = await this.engine().sync({
				full,
				allowLargeDelete,
				onProgress: (done, total) => {
					// Only worth showing for syncs that take a while.
					if (total >= 20) this.setStatus("syncing", `${done} of ${total} pages`);
				},
			});
		} catch (err) {
			this.log.write("sync failed", err);
			this.handleSyncError(err);
			return;
		}
		this.setStatus("idle");
		this.reportSync(report);
		this.refreshViews();
	}

	/**
	 * Before the first sync with a server, lists what would be uploaded to
	 * it: folders that would become new spaces, and pages here that the
	 * server doesn't have. Leftovers from another server, or folders that
	 * don't belong in Quire, are easy to send by mistake, so it asks first.
	 * Pages that exist on both sides are merged, never overwritten.
	 */
	private async confirmFirstSync(): Promise<boolean> {
		const [spaces, tree] = await Promise.all([this.client.spaces(), this.client.tree()]);
		const remoteSpaces = new Set(spaces.map((s) => s.name));
		const remotePages = new Set(tree.notes.map((n) => n.path));
		const newSpaces = this.pages.localSpaces().filter((name) => !remoteSpaces.has(name));
		const newPages: string[] = [];
		for (const file of this.app.vault.getMarkdownFiles()) {
			const q = this.paths.toQuire(file.path);
			if (q !== null && isSyncablePage(q) && !remotePages.has(q)) newPages.push(q);
		}
		if (newSpaces.length === 0 && newPages.length === 0) return true;

		const sample = (items: string[], max = 10) =>
			items.slice(0, max).map((n) => `• ${n}`).join("\n") + (items.length > max ? `\n• …and ${items.length - max} more` : "");
		const parts: string[] = [`This is the first sync between ${this.settings.root ? `"${this.settings.root}"` : "this vault"} and ${this.settings.serverUrl}.`];
		if (newSpaces.length) parts.push(`These folders aren't spaces in Quire yet, and will become spaces there:\n${sample(newSpaces)}`);
		if (newPages.length) parts.push(`These ${newPages.length} page(s) aren't in Quire, and will be uploaded to it:\n${sample(newPages)}`);
		parts.push("If that's not what you want, cancel, then move those files out of the Quire folder (or choose a different Quire folder in the plugin settings).");
		return new Promise((resolve) => {
			new ConfirmModal(this.app, "Upload these to Quire?", parts.join("\n\n"), "Sync and upload", () => resolve(true), () => resolve(false)).open();
		});
	}

	private handleSyncError(err: unknown): void {
		if (err instanceof UnreachableError) {
			this.setStatus("offline", err.message);
		} else if (err instanceof QuireError && err.status === 401) {
			this.setStatus("signed-out");
			new Notice("Quire signed this device out. Sign in again in the plugin settings.");
		} else if (err instanceof LargeDeleteError) {
			this.setStatus("error", "Waiting for you to confirm deletions");
			new ConfirmModal(
				this.app,
				"Delete this many pages?",
				`${err.message} That's a lot at once, which can mean a folder went missing or the Quire folder setting changed. Deleted pages go to the trash on each side.`,
				"Delete them",
				() => this.syncNow(true, true),
			).open();
		} else {
			const message = err instanceof Error ? err.message : String(err);
			this.setStatus("error", message);
			new Notice(`Quire sync failed: ${message}`);
			console.error("Quire sync failed", err);
		}
	}

	private reportSync(r: SyncReport): void {
		for (const kept of r.kept) new Notice(`Kept "${kept.path}" in Quire. ${kept.reason}`, 10000);
		if (r.newConflicts.length) {
			const notice = new Notice(`${r.newConflicts.length} page(s) changed in both Obsidian and Quire. Click to choose what to keep.`, 15000);
			notice.messageEl.onclick = () => this.openConflicts();
		}
		if (r.metaOverridden.length) {
			new Notice(`Changed both here and in Quire since the last sync, so Quire's version was kept: ${r.metaOverridden.join("; ")}.`, 15000);
		}
		if (r.unsyncable.length && !this.warnedUnsyncable) {
			this.warnedUnsyncable = true;
			this.log.write(`pages Quire can't serve: ${r.unsyncable.join(", ")}`);
			const sample = r.unsyncable.slice(0, 3).join(", ");
			new Notice(
				`Quire has ${r.unsyncable.length} page(s) with names its own API won't open (characters like : * ? " < > |), so they aren't synced: ${sample}${r.unsyncable.length > 3 ? "…" : ""}. Rename them in Quire's notes folder to sync them. The full list is in the plugin's debug.log.`,
				20000,
			);
		}
		for (const { path, warnings } of r.secrets) {
			const key = `${path}:${warnings.map((w) => w.label + w.line).join(",")}`;
			if (this.warnedSecrets.has(key)) continue;
			this.warnedSecrets.add(key);
			const what = warnings.map((w) => `${w.label} (line ${w.line})`).join(", ");
			new Notice(
				`"${path}" looks like it holds a secret: ${what}. Pages are plain text, and copied into backups. Add "secrets: ok" to its front matter to stop this warning.`,
				15000,
			);
		}
		if (r.errors.length) {
			console.warn("Quire sync problems", r.errors);
			new Notice(`Quire: ${r.errors.length} item(s) didn't sync. ${r.errors[0].path}: ${r.errors[0].message}`, 10000);
		}
		if (this.settings.notifyAfterSync) {
			const parts = [
				r.pushed.length && `${r.pushed.length} sent`,
				r.pulled.length && `${r.pulled.length} received`,
				r.merged.length && `${r.merged.length} merged`,
				r.deletedRemote.length + r.deletedLocal.length && `${r.deletedRemote.length + r.deletedLocal.length} deleted`,
				r.attachmentsUp + r.attachmentsDown && `${r.attachmentsUp + r.attachmentsDown} attachment(s)`,
			].filter(Boolean);
			if (parts.length) new Notice(`Quire: ${parts.join(", ")}.`);
		}
	}

	/** (Re)starts live events and the background timer for the current settings. */
	restartBackgroundSync(): void {
		this.stopBackgroundSync();
		if (!this.isSignedIn()) return;
		if (this.settings.liveSync && liveEventsSupported()) {
			this.closeEvents = openEventStream({
				url: () => this.settings.serverUrl,
				token: () => this.token(),
				onEvent: (event) => {
					if (event.origin === this.client.clientId) return;
					// A database changed in Quire: embedded copies of it read it again.
					if (event.type === "table") refreshTables(event.paths);
					this.scheduleSync(1);
				},
			});
		}
		// Mobile has no live events, so poll at least every few minutes there.
		const minutes = this.settings.pollMinutes || (Platform.isMobile ? 5 : 0);
		if (minutes > 0) this.pollTimer = window.setInterval(() => this.syncNow(), minutes * 60000);
	}

	private stopBackgroundSync(): void {
		this.closeEvents?.();
		this.closeEvents = null;
		if (this.pollTimer !== null) window.clearInterval(this.pollTimer);
		this.pollTimer = null;
	}

	// --- Status ---------------------------------------------------------------------

	private setStatus(status: SyncStatus, detail = ""): void {
		this.status = status;
		this.statusDetail = detail;
		this.updateStatus();
	}

	/** A short description of where sync stands, for the status bar and sidebar. */
	statusText(): string {
		const conflicts = Object.keys(this.state.conflicts).length;
		if (this.settings.syncMode === "local") return "Quire: local";
		if (!this.settings.serverUrl) return "Quire: not set up";
		switch (this.status) {
			case "syncing":
				return this.statusDetail ? `Quire: syncing ${this.statusDetail}` : "Quire: syncing…";
			case "offline":
				return "Quire: offline";
			case "signed-out":
				return "Quire: signed out";
			case "error":
				return `Quire: ${this.statusDetail || "sync failed"}`;
		}
		if (!this.isSignedIn()) return "Quire: signed out";
		if (conflicts) return `Quire: ${conflicts} conflict${conflicts === 1 ? "" : "s"}`;
		if (!this.state.lastSync) return "Quire: not synced yet";
		const minutes = Math.round((Date.now() - this.state.lastSync) / 60000);
		return minutes < 1 ? "Quire: synced" : `Quire: synced ${minutes} min ago`;
	}

	private updateStatus(): void {
		this.statusEl?.setText(this.statusText());
		this.statusEl?.setAttr("aria-label", this.statusDetail || "Click to sync with Quire");
	}

	/** Redraws the Quire views after a sync or a settings change. */
	refreshViews(): void {
		this.updateStatus();
		for (const leaf of this.app.workspace.getLeavesOfType(SIDEBAR_VIEW)) {
			(leaf.view as QuireSidebarView).render();
		}
	}

	// --- Watching the vault -------------------------------------------------------

	/** Whether a vault path is something sync cares about. */
	private isTracked(vaultPath: string): boolean {
		const q = this.paths.toQuire(vaultPath);
		return q !== null && (isSyncablePage(q) || isAttachment(q));
	}

	private registerVaultEvents(): void {
		const { vault } = this.app;
		let redrawTimer: number | null = null;
		const redraw = () => {
			if (redrawTimer !== null) window.clearTimeout(redrawTimer);
			redrawTimer = window.setTimeout(() => {
				// Without a server, the spaces and page order come from the vault's files.
				if (!this.backend.remote) void this.refreshSpaces().catch(() => this.refreshViews());
				else this.refreshViews();
			}, 300);
		};

		this.registerEvent(
			vault.on("modify", (file) => {
				if (this.own.has(file.path) || !this.isTracked(file.path)) return;
				this.scheduleSync();
			}),
		);
		this.registerEvent(
			vault.on("create", (file) => {
				redraw();
				if (this.own.has(file.path)) return;
				if (this.isTracked(file.path) || file instanceof TFolder) this.scheduleSync();
			}),
		);
		this.registerEvent(
			vault.on("delete", (file) => {
				redraw();
				if (this.own.has(file.path)) return;
				if (this.paths.toQuire(file.path) === null) return;
				void this.pages.followDelete(file);
				this.scheduleSync();
			}),
		);
		this.registerEvent(
			vault.on("rename", (file, oldPath) => {
				redraw();
				if (this.own.has(file.path) || this.own.has(oldPath)) return;
				this.queueMove(file, oldPath);
				void this.pages.followRename(file, oldPath);
				this.scheduleSync();
			}),
		);
	}

	/**
	 * Remembers a rename made in Obsidian so the next sync can replay it in
	 * Quire, keeping the page's history and letting Quire fix links to it.
	 */
	private queueMove(file: TAbstractFile, oldPath: string): void {
		const from = this.paths.toQuire(oldPath);
		const to = this.paths.toQuire(file.path);
		if (from === null || to === null) return; // moved into or out of the Quire folder
		const isPage = file instanceof TFile && isMarkdown(oldPath) && isSyncablePage(from) && isSyncablePage(to);
		const isFolder = file instanceof TFolder && from.includes("/") && to.includes("/");
		if (!isPage && !isFolder) return;
		// Chain A→B then B→C into A→C.
		const prior = this.state.moves.find((m) => m.to === from);
		if (prior) prior.to = to;
		else this.state.moves.push({ from, to });
		void this.saveSyncState();
	}

	// --- Commands and views ---------------------------------------------------------

	private registerCommands(): void {
		this.addCommand({ id: "sync", name: "Sync now", callback: () => this.syncNow(true) });
		this.addCommand({ id: "open-sidebar", name: "Open Quire sidebar", callback: () => this.openSidebar() });
		this.addCommand({ id: "conflicts", name: "Show pages changed in both places", callback: () => this.openConflicts() });
		this.addCommand({
			id: "tasks",
			name: "Open tasks for this space",
			callback: () => this.openTasks(this.activeSpace() || this.settings.currentSpace),
		});
		this.addCommand({
			id: "new-subpage",
			name: "New sub-page of this page",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				const q = file ? this.paths.toQuire(file.path) : null;
				if (!q || !isSyncablePage(q)) return false;
				if (!checking) void this.pages.createPage(stripMd(q), "Untitled");
				return true;
			},
		});
		this.addCommand({
			id: "new-page",
			name: "New page beside this one",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				const q = file ? this.paths.toQuire(file.path) : null;
				const parent = q && isSyncablePage(q) ? parentOf(q) : this.settings.currentSpace;
				if (!parent) return false;
				if (!checking) void this.pages.createPage(parent, "Untitled");
				return true;
			},
		});
		this.addCommand({
			id: "open-in-quire",
			name: "Open this page in Quire",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				const q = file ? this.paths.toQuire(file.path) : null;
				// Only when syncing: in local-only mode a leftover address must not be used.
				if (!q || !isSyncablePage(q) || !this.isSignedIn()) return false;
				if (!checking) window.open(this.client.pageUrl(q));
				return true;
			},
		});
		this.addCommand({
			id: "open-database",
			name: "Show this database",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!file || !this.pages.isDatabase(file)) return false;
				if (!checking) void this.openDatabase(file, false);
				return true;
			},
		});
		this.addCommand({ id: "setup-obsidian", name: "Set up Obsidian like Quire", callback: () => this.offerObsidianSetup() });
		this.addCommand({ id: "search", name: "Search pages, spaces and commands", callback: () => this.openSearch() });
		this.addCommand({ id: "home", name: "Open Home (all spaces)", callback: () => this.openOverview("") });
		this.addCommand({
			id: "overview",
			name: "Open this space's overview",
			callback: () => this.openOverview(this.activeSpace() || this.settings.currentSpace),
		});
		this.addCommand({ id: "page-panel", name: "Open page info panel", callback: () => this.openPagePanel(true) });
		this.addCommand({ id: "calendar", name: "Open calendar", callback: () => this.openCalendar() });
		this.addCommand({ id: "graph", name: "Open this space's graph", callback: () => this.openGraph(this.activeSpace() || this.settings.currentSpace) });
		// Quire's trash lives on the server; in local-only mode deleted files are in Obsidian's trash.
		this.addCommand({
			id: "trash",
			name: "Open Quire trash",
			checkCallback: (checking) => {
				if (!this.isSignedIn()) return false;
				if (!checking) new TrashModal(this.app, this).open();
				return true;
			},
		});
		this.addCommand({ id: "arrange-spaces", name: "Arrange spaces (on Home)", callback: () => this.openOverview("") });
		this.addCommand({
			id: "space-settings",
			name: "Space settings (description, colour, icon)",
			checkCallback: (checking) => {
				const space = this.activeSpace() || this.settings.currentSpace;
				if (!space) return false;
				if (!checking) this.openSpaceSettings(space);
				return true;
			},
		});
		this.addCommand({
			id: "delete-space",
			name: "Delete this space…",
			checkCallback: (checking) => {
				const space = this.activeSpace() || this.settings.currentSpace;
				if (!space || !this.pages.subFolder(space)) return false;
				if (!checking) this.confirmDeleteSpace(space);
				return true;
			},
		});
		// Page history and share links come from the server, so these show only while syncing.
		const pageCommand = (id: string, name: string, run: (path: string) => void) =>
			this.addCommand({
				id,
				name,
				checkCallback: (checking) => {
					const file = this.app.workspace.getActiveFile();
					if (!file || !this.isQuirePage(file) || !this.isSignedIn()) return false;
					if (!checking) run(this.paths.toQuire(file.path) as string);
					return true;
				},
			});
		pageCommand("history", "Page history", (path) => new HistoryModal(this.app, this, path).open());
		pageCommand("share", "Share this page", (path) => new ShareModal(this.app, this, path).open());
		this.addCommand({
			id: "new-page-in-space",
			name: "New page in this space",
			checkCallback: (checking) => {
				const space = this.activeSpace() || this.settings.currentSpace;
				if (!space) return false;
				if (!checking) promptNewPage(this, space);
				return true;
			},
		});
		this.addCommand({
			id: "toggle-full-width",
			name: "Toggle full width for this page",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!file || !this.isQuirePage(file)) return false;
				if (!checking) void this.toggleFullWidth(file);
				return true;
			},
		});
	}

	/** The space of the open page, if it's in the Quire folder. */
	private activeSpace(): string {
		const file = this.app.workspace.getActiveFile();
		const q = file ? this.paths.toQuire(file.path) : null;
		return q && q.includes("/") ? spaceOf(q) : "";
	}

	/**
	 * Shows one of Quire's views in a given leaf. Obsidian restores saved
	 * tabs as placeholders ("deferred" views) that load only when needed, so
	 * the leaf is loaded first. Each Quire view draws when its state is set,
	 * which happens here even when Obsidian reuses the view.
	 */
	async showView(leaf: WorkspaceLeaf, type: string, state: Record<string, unknown> = {}, reveal = true): Promise<void> {
		await leaf.loadIfDeferred();
		await leaf.setViewState({ type, state, active: reveal });
		if (reveal) await this.app.workspace.revealLeaf(leaf);
	}

	/**
	 * Shows a Quire page-like view (Home, Calendar, Graph) in the main area.
	 * An open tab of that kind is reused if it's really on screen. A tab
	 * that isn't (left behind in a closed tab group) is closed, but only
	 * after the new tab exists: closing first can remove the tab group the
	 * new tab would have joined, leaving it off screen.
	 */
	async showInMainArea(type: string, state: Record<string, unknown>, fallback: "tab" | "current"): Promise<void> {
		const { workspace } = this.app;
		const existing = workspace.getLeavesOfType(type).filter((l) => l.getRoot() === workspace.rootSplit);
		let found: WorkspaceLeaf | null = null;
		for (const l of existing) {
			await l.loadIfDeferred();
			if (!found && !l.isDeferred && l.view.containerEl.isConnected) found = l;
		}
		const leaf = found ?? workspace.getLeaf(fallback === "tab" ? "tab" : false);
		for (const l of existing) {
			if (l !== leaf && !l.view.containerEl.isConnected) {
				this.log.write(`closing a ${type} tab that wasn't on screen`);
				l.detach();
			}
		}
		await this.showView(leaf, type, state);
		if (!leaf.view.containerEl.isConnected) this.log.write(`${type} tab still not on screen after opening`);
	}

	async openSidebar(reveal = true): Promise<void> {
		let leaf: WorkspaceLeaf | null = this.app.workspace.getLeavesOfType(SIDEBAR_VIEW)[0] ?? null;
		if (!leaf) {
			leaf = this.app.workspace.getLeftLeaf(false);
			if (!leaf) return;
			await this.showView(leaf, SIDEBAR_VIEW, {}, false);
		}
		if (reveal) await this.app.workspace.revealLeaf(leaf);
	}

	async openTasks(space: string): Promise<void> {
		if (!space) {
			new Notice("Open a page in a space first.");
			return;
		}
		const leaf = this.app.workspace.getLeavesOfType(TASKS_VIEW)[0] ?? this.app.workspace.getRightLeaf(false);
		if (!leaf) return;
		await this.showView(leaf, TASKS_VIEW, { space });
	}

	async openOverview(space: string): Promise<void> {
		await this.showInMainArea(OVERVIEW_VIEW, { space }, "current");
	}

	async openCalendar(): Promise<void> {
		await this.showInMainArea(CALENDAR_VIEW, {}, "tab");
	}

	openSpaceSettings(name: string): void {
		const space = this.state.meta.spaces.find((s) => s.name === name);
		if (!space) {
			new Notice("Sync first: this space isn't in Quire yet.");
			return;
		}
		new SpaceSettingsModal(this.app, this, space).open();
	}

	/** Asks how to delete a space, then deletes it: with all its pages, or after moving them to Unorganized. */
	confirmDeleteSpace(name: string): void {
		const folder = this.pages.subFolder(name);
		if (!folder) {
			new Notice(`There's no space called "${name}" here.`);
			return;
		}
		const keepTarget = name === UNORGANIZED_SPACE ? null : UNORGANIZED_SPACE;
		new DeleteSpaceModal(this.app, name, countPages(folder), keepTarget, this.isSignedIn(), (keepPages) => this.deleteSpace(name, keepPages)).open();
	}

	/**
	 * Deletes a space. With `keepPages`, its pages first move to the
	 * Unorganized space (made if needed), keeping their sub-pages, links and,
	 * when syncing, their history in Quire. Otherwise the space goes with
	 * all its pages; when syncing, it's deleted in Quire straight away, so
	 * Quire's trash holds it as one space that can be restored as a whole.
	 * Everything deleted goes to the trash. Sync is held back meanwhile so
	 * it never sees the space half-moved.
	 */
	async deleteSpace(name: string, keepPages: boolean): Promise<void> {
		try {
			await this.withSyncPaused(async () => {
				if (keepPages) {
					const emptied = await this.pages.moveSpaceContents(name, UNORGANIZED_SPACE);
					if (!emptied) {
						new Notice(`Some of "${name}" couldn't be moved to ${UNORGANIZED_SPACE}, so the space was kept. Nothing was deleted.`);
						return;
					}
				} else if (this.isSignedIn()) {
					await this.deleteSpaceInQuire(name);
				}
				const folder = this.pages.subFolder(name);
				// The whole space goes, so don't ask about each page's sub-pages.
				if (folder) await this.pages.withoutFollowing(() => this.app.fileManager.trashFile(folder));
				if (this.settings.currentSpace === name) {
					this.settings.currentSpace = keepPages ? UNORGANIZED_SPACE : "";
					await this.saveSettings();
				}
				new Notice(keepPages ? `Deleted "${name}". Its pages are now in ${UNORGANIZED_SPACE}.` : `Deleted "${name}" and its pages.`);
			});
		} catch (err) {
			this.log.write(`deleting the space ${name} failed`, err);
			new Notice(`Couldn't delete "${name}": ${err instanceof Error ? err.message : String(err)}`);
		}
		await this.refreshSpaces().catch(() => this.refreshViews());
		this.syncNow();
	}

	/**
	 * Deletes a space in Quire. A space Quire doesn't have (never synced) is
	 * fine; when Quire can't be reached, the next sync deletes it page by
	 * page instead. Any other refusal is passed on, so nothing is deleted here.
	 */
	private async deleteSpaceInQuire(name: string): Promise<void> {
		try {
			await this.client.deleteSpace(name);
		} catch (err) {
			if (err instanceof QuireError && err.status === 404) return;
			if (err instanceof UnreachableError) {
				new Notice(`Can't reach Quire right now, so "${name}" will be deleted there on the next sync.`);
				return;
			}
			throw err;
		}
	}

	/** Reloads spaces, headings and page order (from Quire, or from the vault's Quire files) and redraws. */
	async refreshSpaces(): Promise<void> {
		await this.backend.refreshMeta();
		await this.saveSyncState();
		this.refreshViews();
	}

	private readonly filesBackend = new FilesBackend(this);
	private readonly serverBackend = new ServerBackend(this, this.filesBackend);

	/** The server when syncing with one, else Quire's files in the vault. */
	get backend(): Backend {
		return this.isSignedIn() ? this.serverBackend : this.filesBackend;
	}

	/** Local only, or synced with a server: stop or start syncing and reload spaces to match. */
	async modeChanged(): Promise<void> {
		await this.saveSettings();
		this.stopBackgroundSync();
		this.setStatus("idle");
		if (this.settings.syncMode === "server") {
			this.restartBackgroundSync();
			if (this.isSignedIn()) this.syncNow(true);
		}
		try {
			await this.refreshSpaces();
		} catch (err) {
			this.log.write("reloading spaces after a mode change failed", err);
			this.refreshViews();
		}
	}

	openSearch(): void {
		new QuireSearchModal(this.app, this).open();
	}

	async openPagePanel(reveal: boolean): Promise<void> {
		let leaf: WorkspaceLeaf | null = this.app.workspace.getLeavesOfType(PAGE_PANEL_VIEW)[0] ?? null;
		if (!leaf) {
			leaf = this.app.workspace.getRightLeaf(false);
			if (!leaf) return;
			await this.showView(leaf, PAGE_PANEL_VIEW, {}, false);
		}
		if (reveal) await this.app.workspace.revealLeaf(leaf);
	}

	/** Opens a page, with its rows if it's a database, optionally at a line or in a new tab. */
	async openPage(file: TFile, line?: number, newTab = false): Promise<void> {
		if (line === undefined && this.pages.isDatabase(file)) {
			await this.openDatabase(file, newTab);
			return;
		}
		await this.app.workspace.getLeaf(newTab).openFile(file, line === undefined ? undefined : { eState: { line } });
	}

	/** Quire's graph of one space. */
	async openGraph(space: string): Promise<void> {
		if (!space) {
			new Notice("Open a page in a space first.");
			return;
		}
		await this.showInMainArea(GRAPH_VIEW, { space }, "tab");
	}

	/** Copies a [[link]] to a page, as Quire's "Copy link" does. */
	async copyLink(base: string): Promise<void> {
		const file = this.pages.pageFile(base);
		const link = file ? this.app.fileManager.generateMarkdownLink(file, "") : `[[${base.split("/").pop()}]]`;
		await navigator.clipboard.writeText(link);
		new Notice("Link copied.");
	}

	/** Whether a file is a page in the Quire folder. */
	isQuirePage(file: TAbstractFile): file is TFile {
		const q = this.paths.toQuire(file.path);
		return file instanceof TFile && q !== null && isSyncablePage(q);
	}

	/** Quire's page actions, added to Obsidian's file menu (tab ⋯ and right-click). */
	private addPageMenuItems(menu: Menu, file: TAbstractFile): void {
		if (!this.isQuirePage(file)) return;
		const q = this.paths.toQuire(file.path) as string;
		const base = stripMd(q);
		const node = { base, title: file.basename, file, folder: this.pages.subFolder(base), isDatabase: this.pages.isDatabase(file), children: [] };
		menu.addSeparator();
		menu.addItem((i) => i.setTitle("Add sub-page").setIcon("file-plus-2").setSection("quire").onClick(() => promptNewPage(this, base)));
		menu.addItem((i) => i.setTitle("Move to…").setIcon("folder-input").setSection("quire").onClick(() => promptMove(this, node)));
		menu.addItem((i) =>
			i
				.setTitle("Full width")
				.setIcon("move-horizontal")
				.setSection("quire")
				.setChecked(this.isFullWidth(file))
				.onClick(() => this.toggleFullWidth(file)),
		);
		menu.addItem((i) => i.setTitle("Copy link").setIcon("copy").setSection("quire").onClick(() => this.copyLink(base)));
		if (this.isSignedIn()) {
			menu.addItem((i) => i.setTitle("Page history").setIcon("history").setSection("quire").onClick(() => new HistoryModal(this.app, this, q).open()));
			menu.addItem((i) => i.setTitle("Share…").setIcon("globe").setSection("quire").onClick(() => new ShareModal(this.app, this, q).open()));
			menu.addItem((i) => i.setTitle("Open in Quire").setIcon("external-link").setSection("quire").onClick(() => window.open(this.client.pageUrl(q))));
		}
	}

	private isFullWidth(file: TFile): boolean {
		return this.app.metadataCache.getFileCache(file)?.frontmatter?.width === "full";
	}

	/** Sets or clears "width: full" in the page's front matter, which Quire reads too. */
	private async toggleFullWidth(file: TFile): Promise<void> {
		const full = this.isFullWidth(file);
		await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
			if (full) delete fm.width;
			else fm.width = "full";
		});
	}

	// --- Block editor ------------------------------------------------------------------

	/** Pages opened as Markdown on purpose this session ("Edit as Markdown"), which stay Markdown. */
	private readonly markdownPages = new Set<string>();
	/** Markdown views that already have the "Edit as blocks" button. */
	private readonly blockButtons = new WeakSet<MarkdownView>();

	/**
	 * Opens Quire pages in Quire's block editor. Every Markdown file Obsidian
	 * opens goes through WorkspaceLeaf.setViewState; for a Quire page (and
	 * the Blocks setting), the view type is swapped for the block editor's.
	 */
	private connectBlockEditor(): void {
		const plugin = this;
		this.register(
			around(ObsidianLeaf.prototype, {
				setViewState(next) {
					return function (this: ObsidianLeaf, state, eState) {
						const file = typeof state?.state?.file === "string" ? state.state.file : null;
						if (state?.type === "markdown" && file && plugin.opensAsBlocks(file)) {
							state = { ...state, type: BLOCK_VIEW };
						}
						return next.call(this, state, eState);
					};
				},
			}),
		);
		setEditorBridge(createEditorBridge(this));
		// A database's files changed in the vault (sync, the database view, another editor): embedded copies read them again.
		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				const q = this.paths.toQuire(file.path);
				const db = q && /\.(csv|schema\.json)$/.test(q) ? q.replace(/\.(csv|schema\.json)$/, ".md") : null;
				if (db) refreshTables([db]);
			}),
		);
		// Markdown views of Quire pages get a button to switch to blocks.
		this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.addBlocksButton()));
		this.registerEvent(this.app.workspace.on("file-open", () => this.addBlocksButton()));
	}

	/**
	 * Whether a vault file should open in the block editor. Database pages
	 * always do, whatever the Editor setting, since their rows are shown
	 * there; "Edit as Markdown" still opens their text as Markdown.
	 */
	opensAsBlocks(vaultPath: string): boolean {
		if (this.markdownPages.has(vaultPath)) return false;
		const q = this.paths.toQuire(vaultPath);
		if (q === null || !isSyncablePage(q)) return false;
		return this.settings.editorMode === "blocks" || this.isDatabasePath(vaultPath);
	}

	private isDatabasePath(vaultPath: string): boolean {
		const file = this.app.vault.getAbstractFileByPath(vaultPath);
		return file instanceof TFile && this.pages.isDatabase(file);
	}

	/** Switches a tab to Obsidian's Markdown editor for its page, until switched back. */
	async openAsMarkdown(leaf: WorkspaceLeaf, reason?: string): Promise<void> {
		const file = (leaf.view as { file?: TFile | null }).file;
		if (!file) return;
		this.markdownPages.add(file.path);
		if (reason) new Notice(reason, 8000);
		await leaf.setViewState({ type: "markdown", state: { file: file.path, mode: "source" }, active: true });
	}

	/** Switches a tab showing a Quire page in Markdown back to the block editor. */
	async openAsBlocks(leaf: WorkspaceLeaf): Promise<void> {
		const file = (leaf.view as { file?: TFile | null }).file;
		if (!file) return;
		this.markdownPages.delete(file.path);
		await leaf.setViewState({ type: BLOCK_VIEW, state: { file: file.path }, active: true });
	}

	private addBlocksButton(): void {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!view?.file || this.blockButtons.has(view) || !this.isQuirePage(view.file)) return;
		const database = this.pages.isDatabase(view.file);
		if (this.settings.editorMode !== "blocks" && !database) return;
		this.blockButtons.add(view);
		view.addAction(database ? "table-2" : "blocks", database ? "Show the database" : "Edit as blocks", () => void this.openAsBlocks(view.leaf));
	}

	/** After the Editor setting changes, open tabs of Quire pages switch to match. */
	async editorModeChanged(): Promise<void> {
		this.markdownPages.clear();
		const leaves = [...this.app.workspace.getLeavesOfType("markdown"), ...this.app.workspace.getLeavesOfType(BLOCK_VIEW)];
		for (const leaf of leaves) {
			const file = (leaf.view as { file?: TFile | null }).file;
			if (!file || !this.isQuirePage(file)) continue;
			const type = this.opensAsBlocks(file.path) ? BLOCK_VIEW : "markdown";
			if (leaf.view.getViewType() !== type) await leaf.setViewState({ type, state: { file: file.path } });
		}
	}

	/** Shows the pages with a #tag, in Obsidian's search. */
	searchTag(tag: string): void {
		const search = (this.app as unknown as { internalPlugins?: { getPluginById(id: string): { instance?: { openGlobalSearch?(q: string): void } } | null } }).internalPlugins
			?.getPluginById("global-search")
			?.instance;
		if (search?.openGlobalSearch) search.openGlobalSearch(`tag:#${tag}`);
		else new Notice(`Search for tag:#${tag} to see pages with this tag.`);
	}

	/** The page each tab showed last, so Read mode is applied once per page opened, not on every focus. */
	private readonly lastPageInLeaf = new WeakMap<WorkspaceLeaf, string>();

	/** Sets Obsidian's default view for new tabs to match the Read mode setting. */
	applyReadModeDefault(): void {
		// setConfig isn't in Obsidian's public typings but is how its own settings are saved.
		const vault = this.app.vault as unknown as { setConfig?: (key: string, value: unknown) => void };
		vault.setConfig?.("defaultViewMode", this.settings.openInReadMode ? "preview" : "source");
	}

	/**
	 * Shows a Quire page in reading view when a tab moves to it, as Quire
	 * opens pages in Read mode. A page that's new and empty opens for
	 * editing, and switching a page to editing is left alone after that.
	 */
	private openInReadMode(file: TFile | null): void {
		if (!this.settings.openInReadMode || !file || !this.isQuirePage(file)) return;
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!view || view.file !== file) return;
		const leaf = view.leaf;
		if (this.lastPageInLeaf.get(leaf) === file.path) return;
		this.lastPageInLeaf.set(leaf, file.path);
		const isNew = file.stat.size === 0 && Date.now() - file.stat.ctime < 10_000;
		if (isNew || view.getMode() === "preview") return;
		const state = leaf.getViewState();
		void leaf.setViewState({ ...state, state: { ...state.state, mode: "preview" } });
	}

	/** Lets pages marked "width: full" use the whole window, as in Quire. */
	private applyPageWidths(): void {
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			const view = leaf.view;
			if (!(view instanceof MarkdownView) || !view.file) continue;
			view.containerEl.toggleClass("quire-full-width", this.isFullWidth(view.file));
		}
	}

	/** Opens a database page with its rows, even if it was last opened as Markdown. */
	async openDatabase(file: TFile, newTab: boolean): Promise<void> {
		await this.openDatabaseIn(this.app.workspace.getLeaf(newTab), file);
	}

	async openDatabaseIn(leaf: WorkspaceLeaf, file: TFile): Promise<void> {
		this.markdownPages.delete(file.path);
		await leaf.setViewState({ type: BLOCK_VIEW, state: { file: file.path }, active: true });
	}

	openConflicts(): void {
		new ConflictsModal(this.app, this).open();
	}

	/** Opens the page at a Quire path. */
	openQuirePath(path: string): void {
		const f = this.app.vault.getAbstractFileByPath(normalizePath(this.paths.toVault(path)));
		if (f instanceof TFile) void this.app.workspace.getLeaf(false).openFile(f);
	}

	/** Moves a page within its parent, in Quire's order (on the server, or in the folder's .order.json). */
	async reorderPage(base: string, beforeBase: string): Promise<void> {
		try {
			await this.backend.reorderPage(base, beforeBase);
			await this.refreshSpaces();
		} catch (err) {
			new Notice(err instanceof UnreachableError ? "Reordering needs a connection to Quire." : `Couldn't reorder: ${err instanceof Error ? err.message : err}`);
		}
	}

	/**
	 * Shows the Obsidian settings that make it behave like Quire, and applies
	 * them only if the person agrees.
	 */
	offerObsidianSetup(): void {
		const attachments = this.settings.root ? `${this.settings.root}/attachments` : "attachments";
		const changes: [string, unknown, string][] = [
			["attachmentFolderPath", attachments, `Save pasted images and files to ${attachments}/, where Quire keeps them`],
			["newFileLocation", "current", "Create new notes in the same folder as the current note"],
			["alwaysUpdateLinks", true, "Update links automatically when a page is renamed (Quire does this too)"],
			["showInlineTitle", true, "Show each page's title as a heading above it, as Quire does (Settings → Appearance)"],
			["readableLineLength", true, "Keep pages to a comfortable reading width; pages marked full width use the whole window (Settings → Editor)"],
		];
		new ConfirmModal(
			this.app,
			"Set up Obsidian like Quire?",
			"This changes these Obsidian settings:\n\n" + changes.map(([, , d]) => `• ${d}`).join("\n"),
			"Apply",
			() => {
				// setConfig isn't in Obsidian's public typings but is how its own settings are saved.
				const vault = this.app.vault as unknown as { setConfig?: (key: string, value: unknown) => void };
				if (!vault.setConfig) {
					new Notice("This version of Obsidian can't be set up automatically; change these in Settings → Files and links.");
					return;
				}
				for (const [key, value] of changes) vault.setConfig(key, value);
				new Notice("Obsidian is set up like Quire.");
			},
		).open();
	}
}
