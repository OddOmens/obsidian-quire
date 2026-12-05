// The page as Quire lays it out: a centred column with the page's title on
// top and Quire's block editor below, with room on the left for the block
// handles (the + and ⋮⋮ beside each block). A database page has its rows
// below its text, in Quire's own database component.
//
// Kept apart from the Obsidian view (block-view.tsx) so the same page can be
// drawn outside Obsidian, in dev/editor-preview, to check its styling.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cn } from "cn";
import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import { DatabaseView } from "@/components/database/database-view";
import { DialogsProvider } from "@/components/dialogs";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PageEditor } from "@/editor/page-editor";
import type { EditorEnv } from "@/editor/extensions";

/** Shared by every block editor: caches embedded pages, databases and formula results. */
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });

/**
 * Reads databases again after they changed somewhere else (another device,
 * sync, a spreadsheet app). Without paths, every database.
 */
export function refreshTables(paths?: string[]): void {
	if (!paths) {
		void queryClient.invalidateQueries({ queryKey: ["table"] });
		return;
	}
	for (const path of paths) void queryClient.invalidateQueries({ queryKey: ["table", path] });
}

export interface BlockPageProps {
	/** The page's title (its file name). */
	title: string;
	/** The page's Markdown, without front matter. */
	markdown: string;
	/** Editing (true) or Read mode (false). */
	editable: boolean;
	/** "width: full" in the page's front matter: use the whole pane. */
	fullWidth: boolean;
	/** For a database page, its Quire path: its rows show below its text. */
	database?: string;
	env: Omit<EditorEnv, "slashItems">;
	onChange: (markdown: string) => void;
	/** Renames the page; resolves false if it couldn't, so the old title comes back. */
	onRename: (title: string) => Promise<boolean>;
}

export function BlockPage({ title, markdown, editable, fullWidth, database, env, onChange, onRename }: BlockPageProps) {
	const editorRef = useRef<Editor | null>(null);
	return (
		<QueryClientProvider client={queryClient}>
			{/* Quire's app provides these at the top: the editor's tooltips and the database's prompts need them. */}
			<TooltipProvider delayDuration={400}>
				<DialogsProvider>
				{/* Sized by the pane, not the window, since Obsidian's panes can be narrow in a wide window. */}
				<div className="@container">
				<article className={cn("quire-page mx-auto w-full px-12 pt-8 pb-16 @xl:px-14 @xl:pt-12", fullWidth ? "max-w-none" : "max-w-[52rem]")}>
					<TitleField
						key={title}
						title={title}
						editable={editable}
						onCommit={onRename}
						onEnter={() => editorRef.current?.commands.focus("start")}
					/>
					{/* A database's text is a short description above its rows, so its editor is compact, as in Quire. */}
					<PageEditor
						markdown={markdown}
						editable={editable}
						env={env}
						compact={!!database}
						placeholder={database ? "Add a description, or press / for blocks" : "Type / for blocks"}
						onReady={(editor) => (editorRef.current = editor)}
						onChange={onChange}
					/>
					{database && (
						<div className="mt-8">
							<DatabaseView path={database} editable={editable} />
						</div>
					)}
				</article>
				</div>
				</DialogsProvider>
			</TooltipProvider>
		</QueryClientProvider>
	);
}

/**
 * The page's title, as in Quire: a heading in Read mode, and a text box
 * while editing that renames the page when you leave it or press Enter.
 */
function TitleField({ title, editable, onCommit, onEnter }: { title: string; editable: boolean; onCommit: (title: string) => Promise<boolean>; onEnter: () => void }) {
	const [value, setValue] = useState(title);
	const inputRef = useRef<HTMLTextAreaElement>(null);

	const commit = async () => {
		const next = value.replace(/\s+/g, " ").trim();
		if (!next || next === title) return setValue(title);
		if (!(await onCommit(next))) setValue(title);
	};

	// The text box grows with the title, so a long title wraps like the heading
	// does. It's measured again when its width changes, since a pane can open
	// before it has its final size.
	useEffect(() => {
		const el = inputRef.current;
		if (!el) return;
		const fit = () => {
			el.style.height = "0px";
			el.style.height = `${el.scrollHeight}px`;
		};
		fit();
		let width = el.clientWidth;
		const observer = new ResizeObserver(() => {
			if (el.clientWidth === width) return;
			width = el.clientWidth;
			fit();
		});
		observer.observe(el);
		return () => observer.disconnect();
	}, [value, editable]);

	const cls = "quire-page-title mb-6 text-[2.25rem] leading-tight font-bold tracking-[-0.025em] break-words";
	if (!editable) return <h1 className={cls}>{title}</h1>;
	return (
		<textarea
			ref={inputRef}
			rows={1}
			value={value}
			onChange={(e) => setValue(e.target.value.replace(/\n/g, ""))}
			onBlur={() => void commit()}
			onKeyDown={(e) => {
				if (e.key === "Enter" || (e.key === "ArrowDown" && e.currentTarget.selectionStart === value.length)) {
					e.preventDefault();
					e.currentTarget.blur();
					onEnter();
				}
				if (e.key === "Escape") {
					setValue(title);
					e.currentTarget.blur();
				}
			}}
			aria-label="Page title"
			placeholder="Untitled"
			spellCheck={false}
			className={cn(cls, "block w-full resize-none overflow-hidden bg-transparent outline-none placeholder:text-muted-foreground/40")}
		/>
	);
}
