# Quire's block editor, copied from Quire

These files are Quire's own editor (OddOmens/Quire, `frontend/src`), copied so
Quire pages open in the same editor inside Obsidian. `QUIRE_VERSION` names the
Quire commit they came from. AGPL-3.0-only, as Quire.

To update, copy the same files again from Quire, then re-apply the changes
below. Everything else is Quire's code as it was.

## Copied as they are

- `editor/*` (not the tests), except `render.ts`
- `lib/markdown.ts`, `serialize.ts`, `notes.ts`, `keyboard.ts`, `pointer.ts`, `table.ts`, `dates.ts`
- `components/ui/`: `button`, `command`, `context-menu`, `dialog`, `dropdown-menu`, `empty`, `input`, `input-group`, `label`, `popover`, `select`, `sheet`, `skeleton`, `switch`, `textarea`, `tooltip`
- `components/database/*` (Quire's whole database component: table, board, calendar, gallery and chart views, column settings, filters, sorts, forms, data history, the row panel)
- `components/dialogs.tsx`, `hooks/use-table.ts`, `hooks/use-list-drag.tsx`
- `quire.css` (Quire's `index.css`, kept for reference; `editor.tailwind.css` is built from it)

## Written for Obsidian

- `lib/api.ts`: Quire's API types, copied. The `api` calls the editor and the database component make go to the plugin (`setEditorBridge`), which passes them to the Quire server or, without one, answers database calls from the vault's files (`src/local-tables.ts`).
- `hooks/use-vault.ts`: only what the database component uses (finding pages, following a link, error messages).
- `shims/sonner.ts`: Quire's toasts become Obsidian notices. `shims/react-router.tsx`: links to Quire's pages open on the server; the open row is kept in state.
- `editor/render.ts`: math, diagrams and PDF pages use Obsidian's built-in MathJax, Mermaid and PDF.js, instead of KaTeX, Mermaid and the browser's PDF viewer (Obsidian has none for frames).
- `components/undo-redo.tsx`: only the `HistoryControls` type.
- `shims/next-themes.ts`: the light or dark theme is Obsidian's.
- `editor.tailwind.css`: the editor's styles, with Quire's colour names mapped to Obsidian's theme, plus resets for the Obsidian styles that would otherwise show through (its buttons, text boxes, headings, and its own `callout` and `embed-title` classes). The page around the editor (title and column) is `src/editor/block-page.tsx`.

## Small changes in copied files

- `editor/media.ts` (`pdfPreview`): a PDF's pages come from `pdfPages` in `editor/render.ts` rather than a frame.

- `components/database/database-view.tsx`: "Download as CSV" calls `downloadTable` (the plugin saves the file) instead of linking to the server.

Pop-ups drawn outside the editor carry its style scope, `quire-editor-scope`:

- `components/ui/dropdown-menu.tsx`: added to both menu content class lists.
- `components/ui/tooltip.tsx`: added to the tooltip content class list.
- `components/ui/dialog.tsx`, `sheet.tsx`: added to the overlay and content class lists.
- `components/ui/popover.tsx`, `select.tsx`, `context-menu.tsx`: added to the content (and sub-menu) class lists.
- `editor/touch-bar.tsx`: added to the toolbar's class list.
- `editor/extensions.ts` (`suggestionRender`): added to the `/` menu's element.
