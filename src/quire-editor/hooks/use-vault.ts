// The parts of Quire's use-vault hooks that its database component uses,
// answered from Obsidian: the pages for resolving [[links]], following a
// link, and turning an error into words.

import { useContext, useMemo } from "react"
import { bridge } from "@/lib/api"
import { Resolver } from "@/lib/notes"
import { EditorEnvContext } from "@/editor/views"

/** Words for an error, to show in a message. */
export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** Finds pages by [[link]], from the pages the editor knows. */
export function useResolver(): Resolver {
  const env = useContext(EditorEnvContext)
  return useMemo(() => env?.resolver ?? new Resolver([]), [env])
}

/** What a database cell can do in the vault: follow a page link. */
export function useVaultActions() {
  return useMemo(() => ({ openLink: (target: string, from: string) => bridge()?.openLink(target, from) }), [])
}
