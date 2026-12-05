# Quire for Obsidian

Version 2026.12.1. Work in Obsidian the way Quire works: spaces, pages with sub-pages, tasks, a calendar, a graph and databases. Use it on its own, or two-way sync with your self-hosted Quire server.

## Quire's block editor

Quire pages open in Quire's own block editor, the same one Quire's web app uses (copied into `src/quire-editor`, see its README). You get the same blocks, drag handles (⋮⋮), formatting toolbar, `/` menu, toggles, callouts, tables, columns, media and embeds. Pages open in Read mode; the pencil at the top right switches to editing.

A page is still a Markdown file, saved exactly as Quire saves it, so sync stays clean. Quire's own round-trip tests run against the copy here. A page with Markdown the editor can't represent (raw HTML blocks, footnotes, reference links) opens in Obsidian's Markdown editor instead, so nothing is ever lost.

Prefer Markdown? Settings → Quire → **Editor** → *Markdown*. Any single page can switch with **Edit as Markdown** or **Edit as blocks** at the top right.

## Two ways to use it

- **Local only (the default).** No server needed. Spaces, colours, icons, page order and section headings live in the vault, in the same files Quire keeps in its notes folder (`.space.json`, `.order.json`, `.sections.json`). So the vault stays a valid Quire notes folder that a Quire server can use as-is later. The calendar is built from `@dates` in your pages, and databases are edited in Quire's `.csv` and `.schema.json` files, written exactly as Quire writes them.
- **Sync with a Quire server.** Everything below under "Sync", plus page history, share links, Quire's trash, editable databases, live formulas and bookmark previews, which all come from the server.

Switch between them in Settings → Quire → **Mode**. In local-only mode the plugin never contacts a server, even one set up earlier; commands that need one (page history, sharing, Quire's trash) are hidden until you switch back.

Your section headings, space order, space colours and icons, and page order are kept in the vault in Quire's own files either way. When syncing, they sync both ways like pages do. So switching to local-only keeps them, and changes made locally or offline are sent to Quire on the next sync. If the same setting was changed on both sides, Quire's version is kept and a notice says so.

## What it does

**Sync**

- **Two-way, page by page.** Edits made in Obsidian go to Quire a few seconds after you stop typing; edits made in Quire (or on another device) come back. Each page's version is tracked with the same content hash Quire uses, so only pages that changed are sent.
- **Merges instead of overwriting.** If a page changed on both sides, edits to different lines are merged automatically. Edits to the same lines become a *conflict*: the page is left as it is on this device and isn't synced until you choose **Keep Obsidian's**, **Keep Quire's** or **Merge by hand** (both versions go into the page with `<<<<<<<` markers). If you keep Obsidian's, Quire's version stays in its page history.
- **Renames keep history.** Renaming or moving a page in Obsidian is replayed through Quire's move API, so the page keeps its history and Quire rewrites links to it, including a move into a space made since the last sync.
- **Never overwrites what you're typing.** Before sync reads a page, any unsaved typing in an open editor is saved, so a change arriving from Quire is merged with it rather than replacing it.
- **Live.** On desktop it listens to Quire's change stream and syncs as soon as something changes elsewhere. On mobile it syncs every few minutes and when Obsidian comes back to the foreground.
- **Attachments.** Files in `attachments/` sync both ways. Quire names uploads without spaces (`Pasted image 1.png` becomes `Pasted-image-1.png`); the file is renamed here to match and links to it are updated.
- **Safe by default.** Nothing is ever deleted outright: deletes go to the trash on each side. Edits always win over deletes. A sync that would delete many pages at once stops and asks. The first sync lists the folders that would become new Quire spaces and asks before creating them.

**Working like Quire**

- **Quire sidebar** (the library icon in the ribbon):
  - A space switcher with each space's colour and icon, grouped by your section headings, plus All spaces, Arrange spaces, the space's settings and the Trash.
  - Overview, Tasks, Calendar and Search under it.
  - The space's pages in Quire's order, with sub-pages nested. Hover a page for **⋯** and **+** (add a sub-page). Drag a page between others to reorder it, or onto one to nest it there.
- **Delete a space** from the space switcher (**Delete *space*…**) or the command palette (**Delete this space…**). Choose **Move pages to Unorganized** to keep its pages: they move, with their sub-pages and links, into a space called Unorganized (made if needed, and renamed with " 2", " 3"… if a page of that name is already there), and only the space is deleted. Or delete the space with all its pages. Either way everything goes to the trash. When syncing, moved pages keep their history in Quire, and a space deleted with its pages lands in Quire's trash as one space you can restore whole.
- **Pages and their sub-pages stay together.** In Quire a page with sub-pages is `Roadmap.md` plus a `Roadmap/` folder; rename, move or delete one and the other follows (deleting asks first).
- **Home and space overviews:** space cards, recently updated pages, and links to missing pages with a **Create page** button.
- **Page info panel** (right sidebar): On this page, Sub-pages, Links to and Linked from.
- **Search**, like Quire's ⌘K: pages with their space and parents, spaces, commands, and "Create *your text*". Give it a hotkey under Settings → Hotkeys.
- **Page menu** (a tab's ⋯ or right-click): Add sub-page, Move to…, Full width, Copy link, Page history, Share… and Open in Quire.
- **Page history:** browse saved versions, preview them, and restore one.
- **Share links:** publish a page read-only, copy the link, or stop sharing.
- **Trash:** restore deleted pages, spaces and files.
- **Space settings:** description, colour and icon (any Lucide icon name); **Arrange spaces** sets their order.
- **Tasks:** every open `- [ ]` item in a space with its `@date`; tick one to check it off.
- **Calendar:** every dated database row, to-do and dated line, month by month.
- **Databases:** Quire's own database, below the page's text and wherever a page embeds it (`![[Budget]]`): edit cells, add, move and delete rows, change columns, and add table, board, calendar, gallery and chart views with filters, sorts and totals. Values are checked as Quire checks them (`$1,200` becomes 1200, `tomorrow` a date). Formulas, data history, forms and importing need a server.
- **Quire's Markdown:** `@2026-11-20` dates as chips, `{{ formulas }}` as their values, `[Title](url "bookmark")` as a link card and `[Title](url "embed")` as the site's player (YouTube, Vimeo, Spotify, Figma, Google Docs and the other sites Quire allows), in reading view.
- **Secret warnings:** if a page you write looks like it holds a password, key or token, Quire's warning is shown here too.
- **Full width:** `width: full` in a page's front matter widens it, as in Quire.
- **Set up Obsidian like Quire** (in settings, or the command palette): pasted files go to `attachments/`, new notes go beside the current one, links update on rename, and each page shows its title above it. It shows the changes before making them.

## Install

Until it's in the community plugin list:

```bash
npm install
```

```bash
npm run build
```

Then copy `main.js`, `manifest.json` and `styles.css` into `<your vault>/.obsidian/plugins/quire/`, and turn on **Quire** under Settings → Community plugins. Needs Obsidian 1.11.4 or later (for secret storage).

## Set up

Local only needs nothing more: open the Quire sidebar (the library icon in the ribbon) and create a space. To sync:

1. Settings → Quire → set **Mode** to *Sync with a Quire server*, and enter your **Quire address** (the one you open Quire at, such as `https://quire.your-tailnet.ts.net`).
2. **Sign in** with your Quire password (and two-factor code if you use one). The device shows up in Quire under Settings → Devices, where you can sign it out. Only a session token is kept, in Obsidian's secret storage.
3. Choose the **Quire folder**. Leaving it empty makes the whole vault mirror Quire, which works best: Quire's `attachments/` paths and links then resolve exactly as they do in Quire. A dedicated vault for Quire is the simplest setup.
4. Run **Set up Obsidian like Quire** if you'd like Obsidian's file settings to match.

### How the vault is laid out

The same as Quire's notes folder:

```
<Quire folder>/
  Product/                 ← a space
    Roadmap.md             ← a page
    Roadmap/
      Q1.md                ← a sub-page of Roadmap
    Budget.md              ← a database page (its rows show below its text)
  attachments/             ← pasted images and files
```

Notes at the top of the Quire folder (outside any space) aren't synced, since Quire would move them into a space called General. Hidden files and names Quire doesn't allow (with `: * ? " < > |`) aren't synced either.

## Settings

The settings page has these groups: How you use Quire (the mode), Server and Syncing (when syncing), Vault, Sidebar (space icons: icon, initials or hidden; which views show under the space switcher), Pages, Calendar (first day of the week), Obsidian, Advanced (diagnostic log) and About, with the version and what's new.

## Limits

- When syncing, database rows (`.csv`) and columns (`.schema.json`) aren't copied into the vault; databases are read and changed on the server, and need a connection to do so.
- Without a server, formula and rollup columns show no values, and data history, forms and importing aren't available.
- Page history, sharing and the trash need a connection to Quire; without one, the calendar shows dated lines from this device's pages only.
- Bookmarks and embeds show in reading view, not while editing.
- An attachment edited in place isn't re-sent; Quire treats attachments as write-once.
- Renames made outside Obsidian (in Finder, say) sync as a delete plus a new page, so the page's history in Quire starts again.
- Live sync needs the desktop app; mobile syncs on a timer.

## Development

```bash
npm run dev            # rebuild main.js on every change
npm run css            # rebuild styles.css (plugin styles + the block editor's Tailwind styles)
npm test               # unit tests, including Quire's own editor tests
```

The end-to-end tests start a real Quire server in a temporary folder and sync against it. Build Quire's server first (`go build ./cmd/quire` in Quire's `backend/`), then:

```bash
QUIRE_BIN=/path/to/quire npm run test:server
```

Code layout:

- `src/api/`: Quire's HTTP API and its live event stream
- `src/sync/`: the sync engine. `planner.ts` decides what happens to each page, `merge.ts` does three-way merges, `engine.ts` carries out a sync
- `src/obsidian-local.ts`: the engine's view of the vault
- `src/organizer/`: the sidebar, page/sub-page pairing, tasks, calendar and graph
- `src/render/`: dates and formulas in pages
- `src/editor/`: Quire's block editor as an Obsidian view, with a database page's rows below its text
- `src/quire-editor/`: Quire's editor and database component, copied from Quire (see its README)
- `src/local-tables.ts`: without a server, reads and writes databases' files the way Quire's server does

## License

[AGPL-3.0-only](https://www.gnu.org/licenses/agpl-3.0.html), like Quire.
