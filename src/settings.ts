// Plugin settings and the settings tab.
//
// The tab is laid out in the order people set things up: how they use the
// plugin (local only, or synced with a Quire server), the server and sync
// options when they sync, the folder, then how the sidebar, pages and
// calendar look and behave, Obsidian's own settings, and finally the
// version and what's new.

import { App, Notice, Platform, PluginSettingTab, Setting } from "obsidian";
import { QuireError, UnreachableError } from "./api/client";
import { CHANGELOG } from "./changelog";
import type QuirePlugin from "./main";
import { normaliseFolder } from "./paths";
import { ConfirmModal, SignInModal } from "./ui/modals";

export type SubpageDeletion = "ask" | "always" | "never";
/** "server": two-way sync with a Quire server. "local": no server, Quire's files in the vault. */
export type SyncMode = "local" | "server";
/** How spaces are shown: their icon (or initials) on their colour, initials only, or nothing. */
export type SpaceIconStyle = "icon" | "initials" | "none";
export type WeekStart = "monday" | "sunday";
/** "blocks": Quire's block editor for Quire pages. "markdown": Obsidian's Markdown editor. */
export type EditorMode = "blocks" | "markdown";
/** The block editor's fonts: Quire's (Inter) or the ones set in Obsidian's appearance settings. */
export type EditorFont = "quire" | "obsidian";

/** The views listed under the space switcher, as in Quire. */
export interface SidebarItems {
	overview: boolean;
	graph: boolean;
	tasks: boolean;
	calendar: boolean;
	search: boolean;
}

export interface QuireSettings {
	syncMode: SyncMode;
	/** The Quire server's address, like https://quire.example.ts.net */
	serverUrl: string;
	/** How this device is listed under Quire's Settings → Devices. */
	deviceName: string;
	/** The id of the session token in Obsidian's secret storage ("" before signing in). */
	tokenSecretId: string;
	/** The vault folder that holds Quire's spaces; "" is the whole vault. */
	root: string;

	syncOnStartup: boolean;
	/** Desktop: listen for changes made elsewhere and sync at once. */
	liveSync: boolean;
	/** Seconds to wait after an edit before sending it. */
	pushDelaySeconds: number;
	/** Minutes between background syncs (0 turns them off). */
	pollMinutes: number;
	/** Show a notice after every sync that changed something. */
	notifyAfterSync: boolean;

	spaceIcons: SpaceIconStyle;
	sidebarItems: SidebarItems;
	openSidebarOnStartup: boolean;
	openPagePanelOnStartup: boolean;

	/** Which editor Quire pages open in. */
	editorMode: EditorMode;
	/** Which fonts the block editor uses. */
	editorFont: EditorFont;
	/** Open pages in reading view, as Quire's Read mode. */
	openInReadMode: boolean;
	/** Whether Obsidian's default view has been set to match, once. */
	readModeApplied: boolean;
	/** Open Quire's block menu when "/" is typed. */
	slashMenu: boolean;
	/** Show `@2026-11-20` dates as chips, `{{ formulas }}`, bookmarks, embeds and [TOC]. */
	renderQuireSyntax: boolean;
	/** Rename and move a page's sub-page folder along with it, as Quire does. */
	pairFolders: boolean;
	/** What to do with a deleted page's sub-pages. */
	deleteSubpages: SubpageDeletion;

	weekStart: WeekStart;
	/** Keep a diagnostic log (debug.log in the plugin's folder). */
	debugLog: boolean;

	/** Sidebar state. */
	currentSpace: string;
	expanded: string[];
}

export const DEFAULT_SETTINGS: QuireSettings = {
	syncMode: "local",
	serverUrl: "",
	deviceName: "",
	tokenSecretId: "",
	root: "",
	syncOnStartup: true,
	liveSync: true,
	pushDelaySeconds: 5,
	pollMinutes: 5,
	notifyAfterSync: false,
	spaceIcons: "icon",
	sidebarItems: { overview: true, graph: true, tasks: true, calendar: true, search: true },
	openSidebarOnStartup: true,
	openPagePanelOnStartup: true,
	editorMode: "blocks",
	editorFont: "quire",
	openInReadMode: true,
	readModeApplied: false,
	slashMenu: true,
	renderQuireSyntax: true,
	pairFolders: true,
	deleteSubpages: "ask",
	weekStart: "monday",
	debugLog: false,
	currentSpace: "",
	expanded: [],
};

/**
 * Settings as saved, filled in with defaults. Settings from before there was
 * a choice of mode keep syncing if a server was set up.
 */
export function loadSettings(saved: Partial<QuireSettings> | null): QuireSettings {
	const s = { ...DEFAULT_SETTINGS, ...(saved ?? {}) };
	s.sidebarItems = { ...DEFAULT_SETTINGS.sidebarItems, ...(saved?.sidebarItems ?? {}) };
	if (!saved?.syncMode) s.syncMode = saved?.serverUrl ? "server" : "local";
	return s;
}

/** A name for this device, like "Obsidian on Mac". */
export function defaultDeviceName(): string {
	const os = Platform.isMacOS ? "Mac" : Platform.isWin ? "Windows" : Platform.isLinux ? "Linux" : Platform.isIosApp ? "iPhone or iPad" : Platform.isAndroidApp ? "Android" : "this device";
	return `Obsidian on ${os}`;
}

/** Checks a server address and returns it without a trailing slash, or an error message. */
export function checkServerUrl(raw: string): { url: string } | { error: string } {
	const url = raw.trim().replace(/\/+$/, "");
	if (url === "") return { url };
	try {
		const parsed = new URL(url);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { error: "The address should start with https:// or http://" };
	} catch {
		return { error: "That doesn't look like a web address. Try something like https://quire.example.com" };
	}
	return { url };
}

export class QuireSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private readonly plugin: QuirePlugin,
	) {
		super(app, plugin);
	}

	private get s(): QuireSettings {
		return this.plugin.settings;
	}

	/** Saves and redraws whatever depends on settings (sidebar, pages, status). */
	private async save(): Promise<void> {
		await this.plugin.saveSettings();
		this.plugin.refreshViews();
	}

	override display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.addClass("quire-settings");

		this.renderMode(containerEl);
		if (this.s.syncMode === "server") {
			this.renderServer(containerEl);
			this.renderSyncing(containerEl);
		}
		this.renderFolder(containerEl);
		this.renderSidebar(containerEl);
		this.renderPages(containerEl);
		this.renderCalendar(containerEl);
		this.renderObsidian(containerEl);
		this.renderAdvanced(containerEl);
		this.renderAbout(containerEl);
	}

	// --- How you use it ---------------------------------------------------------------

	private renderMode(el: HTMLElement): void {
		new Setting(el).setName("How you use Quire").setHeading();
		new Setting(el)
			.setName("Mode")
			.setDesc(
				this.s.syncMode === "server"
					? "Pages sync both ways with your Quire server. Page history, share links, the trash and editable databases come from the server."
					: "No server needed. Spaces, pages, colours, icons, order and headings live in this vault, in the same files Quire uses, so a Quire server can take them over later.",
			)
			.addDropdown((d) =>
				d
					.addOption("local", "Local only (no Quire server)")
					.addOption("server", "Sync with a Quire server")
					.setValue(this.s.syncMode)
					.onChange(async (v) => {
						this.s.syncMode = v as SyncMode;
						await this.plugin.modeChanged();
						this.display();
					}),
			);
	}

	// --- Server and syncing -------------------------------------------------------------

	private renderServer(el: HTMLElement): void {
		new Setting(el).setName("Server").setHeading();

		new Setting(el)
			.setName("Quire address")
			.setDesc("The address you open Quire at, such as https://quire.your-tailnet.ts.net")
			.addText((text) => {
				text.setPlaceholder("https://quire.example.com").setValue(this.s.serverUrl);
				// Applied on blur: a new server signs this device out and resets sync.
				text.inputEl.addEventListener("blur", async () => {
					const checked = checkServerUrl(text.getValue());
					if ("error" in checked) {
						new Notice(checked.error);
						return;
					}
					if (checked.url === this.s.serverUrl) return;
					this.s.serverUrl = checked.url;
					text.setValue(checked.url);
					await this.plugin.serverOrFolderChanged();
					this.display();
				});
			});

		const signedIn = this.plugin.isSignedIn();
		const account = new Setting(el)
			.setName(signedIn ? "Signed in" : "Not signed in")
			.setDesc(
				signedIn
					? `This device is listed in Quire as "${this.s.deviceName || defaultDeviceName()}". You can sign it out there under Settings → Devices.`
					: "Sign in with your Quire password. Only a session token is kept, in Obsidian's secret storage; never the password.",
			);
		if (signedIn) {
			account.addButton((b) => b.setButtonText("Check connection").onClick(() => this.checkConnection()));
			account.addButton((b) =>
				b
					.setButtonText("Sign out")
					.setWarning()
					.onClick(async () => {
						await this.plugin.signOut();
						this.display();
					}),
			);
		} else {
			account.addButton((b) =>
				b
					.setButtonText("Sign in")
					.setCta()
					.onClick(() => {
						if (!this.s.serverUrl) {
							new Notice("Enter your Quire address first.");
							return;
						}
						new SignInModal(this.app, this.plugin, () => this.display()).open();
					}),
			);
		}

		new Setting(el)
			.setName("Device name")
			.setDesc("How this device appears in Quire's list of signed-in devices. Takes effect the next time you sign in.")
			.addText((text) =>
				text
					.setPlaceholder(defaultDeviceName())
					.setValue(this.s.deviceName)
					.onChange(async (value) => {
						this.s.deviceName = value.trim();
						await this.plugin.saveSettings();
					}),
			);
	}

	private renderSyncing(el: HTMLElement): void {
		new Setting(el).setName("Syncing").setHeading();

		new Setting(el)
			.setName("Sync now")
			.setDesc(this.plugin.statusText())
			.addButton((b) => b.setButtonText("Sync").onClick(() => this.plugin.syncNow(true)));

		new Setting(el).setName("Sync when Obsidian starts").addToggle((t) =>
			t.setValue(this.s.syncOnStartup).onChange(async (v) => {
				this.s.syncOnStartup = v;
				await this.plugin.saveSettings();
			}),
		);

		new Setting(el)
			.setName("Live sync")
			.setDesc(
				Platform.isDesktopApp
					? "Hear about changes made in Quire or on other devices as they happen, and sync straight away."
					: "Not available on mobile; changes from Quire arrive at the background sync interval below.",
			)
			.addToggle((t) =>
				t
					.setDisabled(!Platform.isDesktopApp)
					.setValue(this.s.liveSync)
					.onChange(async (v) => {
						this.s.liveSync = v;
						await this.plugin.saveSettings();
						this.plugin.restartBackgroundSync();
					}),
			);

		new Setting(el)
			.setName("Send edits after")
			.setDesc("Seconds to wait after you stop typing before your edits are sent to Quire.")
			.addSlider((sl) =>
				sl
					.setLimits(1, 60, 1)
					.setValue(this.s.pushDelaySeconds)
					.setDynamicTooltip()
					.onChange(async (v) => {
						this.s.pushDelaySeconds = v;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(el)
			.setName("Background sync every")
			.setDesc("Minutes between syncs that catch anything missed. 0 turns them off.")
			.addSlider((sl) =>
				sl
					.setLimits(0, 60, 1)
					.setValue(this.s.pollMinutes)
					.setDynamicTooltip()
					.onChange(async (v) => {
						this.s.pollMinutes = v;
						await this.plugin.saveSettings();
						this.plugin.restartBackgroundSync();
					}),
			);

		new Setting(el)
			.setName("Tell me after each sync")
			.setDesc("Show a short notice listing what changed. Conflicts and problems are always shown.")
			.addToggle((t) =>
				t.setValue(this.s.notifyAfterSync).onChange(async (v) => {
					this.s.notifyAfterSync = v;
					await this.plugin.saveSettings();
				}),
			);
	}

	// --- Folder -----------------------------------------------------------------------

	private renderFolder(el: HTMLElement): void {
		new Setting(el).setName("Vault").setHeading();
		new Setting(el)
			.setName("Quire folder")
			.setDesc("The folder in this vault that holds Quire's spaces: one folder per space, with attachments/ beside them. Leave empty to use the whole vault, which works best.")
			.addText((text) => {
				text.setPlaceholder("(whole vault)").setValue(this.s.root);
				// Applied on blur rather than on every keystroke: changing it resets sync.
				text.inputEl.addEventListener("blur", async () => {
					const folder = normaliseFolder(text.getValue());
					if (folder === this.s.root) return;
					new ConfirmModal(
						this.app,
						"Change the Quire folder?",
						this.s.syncMode === "server"
							? "The next sync will compare the new folder with Quire from scratch. Pages that differ are merged or listed as conflicts; nothing is deleted."
							: "Spaces will be read from the new folder.",
						"Change folder",
						async () => {
							this.s.root = folder;
							await this.plugin.serverOrFolderChanged();
							this.display();
						},
						() => text.setValue(this.s.root),
					).open();
				});
			});
	}

	// --- Sidebar ------------------------------------------------------------------------

	private renderSidebar(el: HTMLElement): void {
		new Setting(el).setName("Sidebar").setHeading();

		new Setting(el)
			.setName("Space icons")
			.setDesc("How spaces appear in the switcher, on Home and in menus.")
			.addDropdown((d) =>
				d
					.addOption("icon", "Icon on the space's colour")
					.addOption("initials", "Initials on the space's colour")
					.addOption("none", "Don't show")
					.setValue(this.s.spaceIcons)
					.onChange(async (v) => {
						this.s.spaceIcons = v as SpaceIconStyle;
						await this.save();
					}),
			);

		// One switch per view listed under the space switcher, above the pages.
		const items: [keyof SidebarItems, string, string][] = [
			["overview", "Show Overview", "The space's description, its recently changed pages and links to pages not made yet."],
			["graph", "Show Graph", "How the space's pages link to each other."],
			["tasks", "Show Tasks", "Every open to-do in the space, grouped by page."],
			["calendar", "Show Calendar", "A month of dated rows, to-dos and @dates."],
			["search", "Show Search", "Find a page or space by name, or run a Quire command."],
		];
		for (const [key, name, desc] of items) {
			new Setting(el)
				.setName(name)
				.setDesc(desc)
				.addToggle((t) =>
					t.setValue(this.s.sidebarItems[key]).onChange(async (v) => {
						this.s.sidebarItems[key] = v;
						await this.save();
					}),
				);
		}

		new Setting(el).setName("Open the Quire sidebar when Obsidian starts").addToggle((t) =>
			t.setValue(this.s.openSidebarOnStartup).onChange(async (v) => {
				this.s.openSidebarOnStartup = v;
				await this.plugin.saveSettings();
			}),
		);

		new Setting(el)
			.setName("Open the page panel when Obsidian starts")
			.setDesc("The right-hand panel with the open page's outline, sub-pages and links.")
			.addToggle((t) =>
				t.setValue(this.s.openPagePanelOnStartup).onChange(async (v) => {
					this.s.openPagePanelOnStartup = v;
					await this.plugin.saveSettings();
				}),
			);
	}

	// --- Pages and editing ------------------------------------------------------------------

	private renderPages(el: HTMLElement): void {
		new Setting(el).setName("Pages").setHeading();

		new Setting(el)
			.setName("Editor")
			.setDesc(
				"Blocks: Quire's own editor, with the same blocks, drag handles, toolbar and / menu as Quire. Markdown: Obsidian's editor. Either way the page is saved as the same Markdown file, and any page can switch with “Edit as Markdown” or “Edit as blocks” at the top right.",
			)
			.addDropdown((d) =>
				d
					.addOption("blocks", "Blocks (Quire's editor)")
					.addOption("markdown", "Markdown (Obsidian's editor)")
					.setValue(this.s.editorMode)
					.onChange(async (v) => {
						this.s.editorMode = v as EditorMode;
						await this.plugin.saveSettings();
						await this.plugin.editorModeChanged();
						this.display();
					}),
			);

		if (this.s.editorMode === "blocks") {
			new Setting(el)
				.setName("Editor font")
				.setDesc("The fonts of the block editor. Quire's: Inter, as in Quire. Obsidian's: the text and code fonts from Obsidian's appearance settings.")
				.addDropdown((d) =>
					d
						.addOption("quire", "Quire's (Inter)")
						.addOption("obsidian", "Obsidian's")
						.setValue(this.s.editorFont)
						.onChange(async (v) => {
							this.s.editorFont = v as EditorFont;
							await this.plugin.saveSettings();
						}),
				);
		}

		new Setting(el)
			.setName("Open pages in Read mode")
			.setDesc("Pages open for reading; the button at the top right of a page switches it to editing. New, empty pages open for editing.")
			.addToggle((t) =>
				t.setValue(this.s.openInReadMode).onChange(async (v) => {
					this.s.openInReadMode = v;
					this.plugin.applyReadModeDefault();
					await this.plugin.saveSettings();
				}),
			);

		new Setting(el)
			.setName("Block menu on / in the Markdown editor")
			.setDesc("The block editor always has Quire's / menu. This adds it to Obsidian's Markdown editor: type / at the start of a line (or after a space) for headings, lists, to-dos, toggles, callouts, tables, pictures, bookmarks, embeds, sub-pages and more. If Obsidian's own Slash commands plugin is on, turn it off so the two menus don't compete.")
			.addToggle((t) =>
				t.setValue(this.s.slashMenu).onChange(async (v) => {
					this.s.slashMenu = v;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(el)
			.setName("Show Quire's Markdown")
			.setDesc("In reading view: @2026-11-20 dates as chips, {{ formulas }} as their values (with a server), bookmark cards, embedded players and [TOC] tables of contents.")
			.addToggle((t) =>
				t.setValue(this.s.renderQuireSyntax).onChange(async (v) => {
					this.s.renderQuireSyntax = v;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(el)
			.setName("Keep sub-pages with their page")
			.setDesc("When you rename or move a page, its folder of sub-pages goes with it, and the other way round.")
			.addToggle((t) =>
				t.setValue(this.s.pairFolders).onChange(async (v) => {
					this.s.pairFolders = v;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(el)
			.setName("When a page with sub-pages is deleted")
			.setDesc("In Quire, deleting a page deletes its sub-pages too. Deleted files go to the trash either way.")
			.addDropdown((d) =>
				d
					.addOption("ask", "Ask me")
					.addOption("always", "Delete the sub-pages too")
					.addOption("never", this.s.syncMode === "server" ? "Keep the sub-pages (the page comes back on the next sync)" : "Keep the sub-pages")
					.setValue(this.s.deleteSubpages)
					.onChange(async (v) => {
						this.s.deleteSubpages = v as SubpageDeletion;
						await this.plugin.saveSettings();
					}),
			);
	}

	private renderCalendar(el: HTMLElement): void {
		new Setting(el).setName("Calendar").setHeading();
		new Setting(el).setName("Weeks start on").addDropdown((d) =>
			d
				.addOption("monday", "Monday")
				.addOption("sunday", "Sunday")
				.setValue(this.s.weekStart)
				.onChange(async (v) => {
					this.s.weekStart = v as WeekStart;
					await this.save();
				}),
		);
	}

	private renderObsidian(el: HTMLElement): void {
		new Setting(el).setName("Obsidian").setHeading();
		new Setting(el)
			.setName("Set up Obsidian like Quire")
			.setDesc("Pasted files go to attachments/, new notes go beside the current one, links update on rename, and each page shows its title above it. You'll see the changes before they're made.")
			.addButton((b) => b.setButtonText("Review changes").onClick(() => this.plugin.offerObsidianSetup()));
	}

	private renderAdvanced(el: HTMLElement): void {
		new Setting(el).setName("Advanced").setHeading();
		new Setting(el)
			.setName("Diagnostic log")
			.setDesc("Keep a log of sync problems and errors in debug.log in the plugin's folder, to help track down a problem. It never holds page contents or your sign-in token.")
			.addToggle((t) =>
				t.setValue(this.s.debugLog).onChange(async (v) => {
					this.s.debugLog = v;
					await this.plugin.saveSettings();
				}),
			);
	}

	// --- About ---------------------------------------------------------------------------

	private renderAbout(el: HTMLElement): void {
		new Setting(el).setName("About").setHeading();
		new Setting(el).setName("Version").setDesc(`Quire for Obsidian ${this.plugin.manifest.version}`);

		const box = el.createDiv({ cls: "quire-changelog" });
		box.createDiv({ text: "What's new", cls: "setting-item-name" });
		CHANGELOG.forEach((release, i) => {
			const details = box.createEl("details");
			if (i === 0) details.open = true;
			const summary = details.createEl("summary");
			summary.createSpan({ text: release.version, cls: "quire-changelog-version" });
			summary.createSpan({ text: ` · ${new Date(release.date + "T12:00").toLocaleDateString(undefined, { dateStyle: "medium" })}`, cls: "quire-muted" });
			const list = details.createEl("ul");
			for (const note of release.notes) list.createEl("li", { text: note });
		});
	}

	private async checkConnection(): Promise<void> {
		try {
			const session = await this.plugin.client.session();
			if (session.authenticated) new Notice(`Connected to Quire ${session.version}.`);
			else new Notice("Quire no longer recognises this device. Sign in again.");
		} catch (err) {
			if (err instanceof UnreachableError) new Notice(err.message);
			else if (err instanceof QuireError) new Notice(`Quire: ${err.message}`);
			else throw err;
		}
	}
}
