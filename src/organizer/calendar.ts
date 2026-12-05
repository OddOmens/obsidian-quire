// Quire's calendar: month by month, every database row placed on a date by a
// calendar view, plus dated to-dos and lines (@2026-11-20) from pages. The
// server gathers the events, so this needs a connection to Quire.

import { ItemView, normalizePath, setIcon, TFile, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import { UnreachableError } from "../api/client";
import type { CalendarEvent } from "../api/types";
import type QuirePlugin from "../main";

export const CALENDAR_VIEW = "quire-calendar";

/** Quire's option colour names, as CSS colours. */
export const OPTION_COLOURS: Record<string, string> = {
	gray: "#64748b",
	brown: "#a16207",
	orange: "#f97316",
	amber: "#f59e0b",
	yellow: "#eab308",
	green: "#22c55e",
	teal: "#14b8a6",
	blue: "#3b82f6",
	purple: "#8b5cf6",
	pink: "#ec4899",
	red: "#ef4444",
};

/** A date as YYYY-MM-DD in local time. */
function isoDate(d: Date): string {
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export class QuireCalendarView extends ItemView {
	/** The first day of the month shown. */
	private month = new Date(new Date().getFullYear(), new Date().getMonth(), 1);

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: QuirePlugin,
	) {
		super(leaf);
	}

	getViewType(): string {
		return CALENDAR_VIEW;
	}

	getDisplayText(): string {
		return "Calendar";
	}

	override getIcon(): string {
		return "calendar-days";
	}

	override async onOpen(): Promise<void> {
		this.render();
	}

	/** Called whenever the calendar is shown, including when an open tab is reused. */
	override async setState(state: unknown, result: ViewStateResult): Promise<void> {
		await super.setState(state, result);
		this.render();
	}

	private shift(months: number): void {
		this.month = months === 0 ? new Date(new Date().getFullYear(), new Date().getMonth(), 1) : new Date(this.month.getFullYear(), this.month.getMonth() + months, 1);
		this.render();
	}

	/** Counts renders, so events that arrive after the month changed are dropped. */
	private generation = 0;

	/**
	 * Draws the month grid at once, so the calendar always shows, even
	 * offline or with nothing dated, then adds Quire's events as they arrive.
	 * Nothing here waits on the network: Obsidian treats a view as busy until
	 * its open and setState calls finish.
	 */
	render(): void {
		const generation = ++this.generation;
		const root = this.contentEl;
		root.empty();
		root.addClass("quire-calendar");

		const bar = root.createDiv({ cls: "quire-calendar-bar" });
		bar.createEl("h2", { text: this.month.toLocaleDateString(undefined, { month: "long", year: "numeric" }) });
		const nav = bar.createDiv({ cls: "quire-actions" });
		const button = (icon: string, label: string, months: number) => {
			const b = nav.createDiv({ cls: "clickable-icon", attr: { "aria-label": label } });
			setIcon(b, icon);
			b.onclick = () => this.shift(months);
		};
		button("chevron-left", "Previous month", -1);
		const today = nav.createEl("button", { text: "Today" });
		today.onclick = () => this.shift(0);
		button("chevron-right", "Next month", 1);

		// Whole weeks, from the one holding the 1st to the one holding the last day.
		const sunday = this.plugin.settings?.weekStart === "sunday";
		const offset = (d: Date) => (sunday ? d.getDay() : (d.getDay() + 6) % 7);
		const first = new Date(this.month);
		const start = new Date(first);
		start.setDate(first.getDate() - offset(first));
		const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
		const end = new Date(last);
		end.setDate(last.getDate() + (6 - offset(last)));

		const status = root.createDiv({ cls: "quire-muted quire-calendar-status", text: "Loading dates from Quire…" });
		const grid = root.createDiv({ cls: "quire-calendar-grid" });
		const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
		for (const name of sunday ? ["Sun", ...days.slice(0, 6)] : days) grid.createDiv({ text: name, cls: "quire-calendar-head" });
		const cells = new Map<string, HTMLElement>();
		const todayKey = isoDate(new Date());
		for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
			const key = isoDate(d);
			const cell = grid.createDiv({ cls: "quire-calendar-day" });
			if (d.getMonth() !== this.month.getMonth()) cell.addClass("is-other-month");
			if (key === todayKey) cell.addClass("is-today");
			cell.createDiv({ text: String(d.getDate()), cls: "quire-calendar-date" });
			cells.set(key, cell);
		}

		void this.fillEvents(generation, start, end, cells, status);
	}

	/** Fetches the events for the weeks shown and puts each on its days. */
	private async fillEvents(generation: number, start: Date, end: Date, cells: Map<string, HTMLElement>, status: HTMLElement): Promise<void> {
		let events: CalendarEvent[];
		let note: string | undefined;
		try {
			({ events, note } = await this.plugin.backend.calendar(isoDate(start), isoDate(end)));
		} catch (err) {
			if (generation !== this.generation) return;
			this.plugin.log?.write("calendar: loading events failed", err);
			status.setText(
				err instanceof UnreachableError ? "Can't reach Quire right now, so dated items aren't shown." : `Couldn't load dated items: ${err instanceof Error ? err.message : err}`,
			);
			return;
		}
		if (generation !== this.generation) return;
		const where = this.plugin.backend.remote ? "from Quire" : "from this vault's pages";
		status.setText(
			note ??
				(events.length
					? `${events.length} dated item${events.length === 1 ? "" : "s"} ${where}`
					: "Nothing dated in these weeks. The calendar lists lines with an @date, such as @2026-11-20" +
						(this.plugin.backend.remote ? ", and database rows from calendar views." : "."))
		);
		for (const e of events) {
			// Multi-day events show on each day they cover within the grid.
			const from = new Date(e.start.slice(0, 10) + "T00:00");
			const to = e.end ? new Date(e.end.slice(0, 10) + "T00:00") : from;
			for (const d = new Date(from); d <= to && d <= end; d.setDate(d.getDate() + 1)) {
				const cell = d >= start ? cells.get(isoDate(d)) : undefined;
				if (cell) this.renderEvent(cell, e);
			}
		}
	}

	private renderEvent(cell: HTMLElement, e: CalendarEvent): void {
		const chip = cell.createDiv({ cls: "quire-calendar-event", attr: { "aria-label": `${e.title} · ${e.table}${e.label ? ` · ${e.label}` : ""}` } });
		if (e.done) chip.addClass("is-done");
		chip.style.borderLeftColor = OPTION_COLOURS[e.color ?? ""] ?? "var(--interactive-accent)";
		const time = e.start.length > 10 ? e.start.slice(11, 16) + " " : "";
		chip.setText(`${e.kind === "task" ? "☐ " : ""}${time}${e.title}`);
		chip.onclick = () => void this.openEvent(e);
	}

	/**
	 * Opens what an event belongs to. (Not named "open": that's the method
	 * Obsidian calls to put a view on screen, and replacing it leaves the
	 * tab blank.)
	 */
	private async openEvent(e: CalendarEvent): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(normalizePath(this.plugin.paths.toVault(e.path)));
		if (!(file instanceof TFile)) return;
		// A dated line opens its page at that line; a row opens its database.
		if (e.kind) await this.plugin.openPage(file, e.line !== undefined ? e.line - 1 : undefined);
		else await this.plugin.openDatabase(file, false);
	}
}
