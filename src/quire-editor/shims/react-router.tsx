// Stands in for react-router inside Obsidian, for the two things Quire's
// database component uses from it:
//   - Link: links to Quire's own pages (a form's page) open in the browser,
//     on the Quire server;
//   - useSearchParams: the open row, which Quire keeps in the address, is
//     kept in the component's state instead (Obsidian has no address bar).

import { useCallback, useState, type AnchorHTMLAttributes } from "react"
import { bridge } from "@/lib/api"

export function Link({ to, onClick, children, ...rest }: { to: string } & AnchorHTMLAttributes<HTMLAnchorElement>) {
  const server = bridge()?.serverUrl() ?? ""
  return (
    <a
      {...rest}
      href={server ? server + to : undefined}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => {
        onClick?.(e)
        if (!server) {
          e.preventDefault()
          bridge()?.notify("This opens in Quire, which needs a Quire server.", { kind: "info" })
        }
      }}
    >
      {children}
    </a>
  )
}

type Init = URLSearchParams | ((prev: URLSearchParams) => URLSearchParams)

export function useSearchParams(): [URLSearchParams, (next: Init, options?: unknown) => void] {
  const [params, setParams] = useState(() => new URLSearchParams())
  const set = useCallback((next: Init) => setParams((prev) => (typeof next === "function" ? next(prev) : next)), [])
  return [params, set]
}
