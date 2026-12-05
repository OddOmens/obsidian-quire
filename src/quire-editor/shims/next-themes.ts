// Stands in for next-themes inside Obsidian: the theme is Obsidian's own,
// light or dark, and follows it when it changes.

import { useEffect, useState } from "react"

const isDark = () => document.body.classList.contains("theme-dark")

export function useTheme(): { resolvedTheme: "dark" | "light"; theme: string } {
  const [dark, setDark] = useState(isDark)
  useEffect(() => {
    const observer = new MutationObserver(() => setDark(isDark()))
    observer.observe(document.body, { attributes: true, attributeFilter: ["class"] })
    return () => observer.disconnect()
  }, [])
  const resolvedTheme = dark ? "dark" : "light"
  return { resolvedTheme, theme: resolvedTheme }
}
