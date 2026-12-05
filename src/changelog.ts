// What changed in each version, newest first. Shown under "What's new" in
// the plugin's settings; keep it in plain words, from the reader's side.

export interface Release {
	version: string;
	/** YYYY-MM-DD */
	date: string;
	notes: string[];
}

export const CHANGELOG: Release[] = [
	{
		version: "2026.12.1",
		date: "2026-12-05",
		notes: [
			"Quire's own block editor for Quire pages: Quire's page layout and title, and the same blocks, drag handles, formatting toolbar and / menu as Quire, saving the same Markdown. Rename a page by editing its title. Switch to Obsidian's Markdown editor in settings, or per page with “Edit as Markdown”.",
				"Blocks look as they do in Quire, in Quire's font (Inter, or Obsidian's fonts if you prefer): PDFs show their pages, and players, code and diagrams match Quire's styling.",
			"Works without a Quire server: choose “Local only” and the plugin keeps Quire's spaces, colours, icons, page order and headings in the vault's own Quire files.",
			"Two-way sync with a Quire server: merges edits made in both places, keeps renames and history, syncs attachments, and asks before large deletions or a first upload.",
			"Quire sidebar: space switcher with icons and section headings; Overview, Graph, Tasks, Calendar and Search; pages in Quire's order with drag and drop.",
			"Home with space cards you can drag between sections, and section headings you can add, rename, reorder and remove.",
			"Graph of each space, laid out the way Quire draws it.",
			"Calendar of dated rows, to-dos and @dates, always shown as a month even when nothing is dated.",
			"Quire's “/” block menu: headings, lists, to-dos, toggles, callouts, tables, media, bookmarks, embeds, sub-pages, dates, formulas and more.",
			"Databases are Quire's own, on their own page and embedded in another (![[Budget]]): edit cells, add, move and delete rows, change columns, add table, board, calendar, gallery and chart views, filter and sort. With a server, changes go to Quire; without one, they're saved to the database's files exactly as Quire writes them (formulas need a server).",
			"A database page shows its text, then its rows, as in Quire; renaming it brings its rows and columns files along.",
			"Page history, share links, trash and space settings with a server.",
			"Pages open in Read mode, honour full width, and show Quire's dates, formulas, bookmarks, embeds and table of contents.",
			"Settings in clear groups, with options for space icons, which sidebar items show and the first day of the week.",
		],
	},
];
