// Math, diagrams and PDF pages for the Quire editor inside Obsidian. Quire
// loads KaTeX and Mermaid itself, and shows PDFs in the browser's viewer;
// Obsidian already ships MathJax, Mermaid and PDF.js (and has no browser PDF
// viewer for frames), so the plugin uses those instead.

import { finishRenderMath, loadMathJax, loadMermaid, loadPdfJs, renderMath as obsidianRenderMath } from "obsidian"

/** Renders a LaTeX formula into an element, inline or as a block. */
export async function renderMath(el: HTMLElement, latex: string, displayMode: boolean) {
  await loadMathJax()
  el.empty()
  el.appendChild(obsidianRenderMath(latex || "\\square", displayMode))
  await finishRenderMath()
}

let mermaidTheme = ""
let seq = 0

/** Renders a Mermaid diagram to SVG. Strict mode keeps diagrams from running script or loading links. */
export async function renderMermaid(code: string, dark: boolean): Promise<string> {
  const mermaid = await loadMermaid()
  const theme = dark ? "dark" : "neutral"
  if (theme !== mermaidTheme) {
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme, fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif" })
    mermaidTheme = theme
  }
  const { svg } = await mermaid.render(`quire-mermaid-${++seq}`, code)
  return svg
}

/**
 * A PDF's pages, drawn one under another with Obsidian's PDF.js, in a box
 * the size of Quire's PDF viewer. Pages are drawn the first time the box
 * scrolls into view, so a long page of PDFs stays quick to open.
 */
export function pdfPages(url: string, title: string): HTMLElement {
  const box = document.createElement("div")
  box.className = "media-pdf-pages"
  box.setAttribute("role", "document")
  box.setAttribute("aria-label", title)
  const draw = async () => {
    const pdfjs = await loadPdfJs()
    const doc = await pdfjs.getDocument(url).promise
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n)
      const width = box.clientWidth - 24 || 680
      const base = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: (width / base.width) * window.devicePixelRatio })
      const canvas = document.createElement("canvas")
      canvas.width = viewport.width
      canvas.height = viewport.height
      canvas.style.width = `${width}px`
      box.append(canvas)
      await page.render({ canvasContext: canvas.getContext("2d")!, viewport }).promise
    }
  }
  const start = () =>
    draw().catch(() => {
      box.textContent = "This PDF couldn't be shown. Use Open to see it."
      box.classList.add("is-error")
    })
  if (typeof IntersectionObserver === "undefined") {
    void start()
    return box
  }
  const seen = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return
    seen.disconnect()
    void start()
  })
  seen.observe(box)
  return box
}
