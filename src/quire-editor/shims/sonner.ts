// Stands in for sonner, the toast library Quire's web app uses: each toast
// becomes one of Obsidian's notices, through the plugin (lib/api.ts's
// bridge). Toasts with an id replace the one shown before with that id, as
// in sonner, so "Importing…" can turn into "Added 12 rows".

import { bridge } from "@/lib/api"

type Kind = "error" | "warning" | "success" | "info"
type Options = { id?: string | number; description?: string; action?: { label: string; onClick: () => void } }

const shown = new Map<string | number, { hide: () => void }>()
let nextId = 1

function show(kind: Kind, message: string, options: Options = {}, sticky = false): string | number {
  const id = options.id ?? nextId++
  shown.get(id)?.hide()
  const text = options.description ? `${message}\n${options.description}` : message
  const handle = bridge()?.notify(text, { kind, action: options.action, sticky })
  if (handle) shown.set(id, handle)
  return id
}

export const toast = Object.assign((message: string, options?: Options) => show("info", message, options), {
  error: (message: string, options?: Options) => show("error", message, options),
  warning: (message: string, options?: Options) => show("warning", message, options),
  success: (message: string, options?: Options) => show("success", message, options),
  info: (message: string, options?: Options) => show("info", message, options),
  message: (message: string, options?: Options) => show("info", message, options),
  /** Stays up until replaced by a toast with the same id, or dismissed. */
  loading: (message: string, options?: Options) => show("info", message, options, true),
  dismiss: (id?: string | number) => {
    if (id === undefined) {
      for (const handle of shown.values()) handle.hide()
      shown.clear()
      return
    }
    shown.get(id)?.hide()
    shown.delete(id)
  },
})
