import mermaid from "mermaid"
import { buildGraph } from "./graph.mjs"
import { layoutRows } from "./legend-layout.mjs"
import { toMermaid } from "./mermaid.mjs"
import { programNameFromPath } from "./program-name.mjs"
import { entriesFromZip } from "./zip-entries.mjs"

mermaid.initialize({
  startOnLoad: false,
  securityLevel: "strict",
  // Plain SVG text labels (not HTML in foreignObject) keep the exported
  // SVG portable and let the PNG export draw it onto a canvas.
  htmlLabels: false,
  maxEdges: 10000,
  maxTextSize: 10_000_000,
})

const $ = id => document.getElementById(id)

const state = { graph: null, source: "", baseName: "program-flow" }
let renderCount = 0

function showError(message) {
  $("error").textContent = message
  $("error").hidden = false
}

function clearError() {
  $("error").hidden = true
  $("error").textContent = ""
}

function pluralize(n, word) {
  return `${n} ${word}${n === 1 ? "" : "s"}`
}

// In text-label mode Mermaid decodes &lt; &gt; &amp; but leaves &quot;
// literal, so restore double quotes in the rendered labels.
function fixQuotes(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeValue.includes("&quot;")) {
      node.nodeValue = node.nodeValue.replaceAll("&quot;", '"')
    }
  }
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

const SVG_NS = "http://www.w3.org/2000/svg"

// Geometry and colours of the legend drawn into exported images. The
// colours are the page's light-scheme ones: exports are always on white.
const LEGEND = {
  margin: 8,
  padX: 12,
  padY: 8,
  rowHeight: 22,
  itemGap: 20,
  partGap: 6,
  radius: 6,
  background: "#f4f4f4",
  border: "#c9c9c9",
  color: "#5c5c5c",
  // Mermaid's default diagram font, so the legend matches the node labels.
  textFont: '14px "trebuchet ms", verdana, arial, sans-serif',
  codeFont: "13px SFMono-Regular, Menlo, Consolas, monospace",
  // A standalone SVG is drawn with the viewer's fonts, which may be wider
  // than the ones measured here.
  widthSlack: 1.08,
}

// Styles go in the style attribute, not presentation attributes, so that
// Mermaid's embedded stylesheet cannot override them.
function svgElement(name, attributes = {}, style = {}) {
  const element = document.createElementNS(SVG_NS, name)
  for (const [key, value] of Object.entries(attributes)) {
    element.setAttribute(key, value)
  }
  Object.assign(element.style, style)
  return element
}

// The legend's content is read from the page so the wording lives only in
// index.html. Each item is a glyph followed by text and <code> parts.
function legendItems() {
  const context = document.createElement("canvas").getContext("2d")

  return [...document.querySelectorAll(".legend li")].map(li => {
    const glyph = li.querySelector(".swatch, .edge")
    const isSwatch = glyph.classList.contains("swatch")
    const glyphWidth = isSwatch ? 22 : 26
    const parts = []
    let x = glyphWidth

    for (const node of li.childNodes) {
      if (node === glyph) continue
      const text = node.textContent.replace(/\s+/g, " ").trim()
      if (!text) continue
      const font = node.nodeName === "CODE" ? LEGEND.codeFont : LEGEND.textFont
      context.font = font
      x += LEGEND.partGap
      parts.push({ text, font, x })
      x += Math.ceil(context.measureText(text).width * LEGEND.widthSlack)
    }

    return {
      isSwatch,
      broken:
        glyph.classList.contains("dashed") ||
        glyph.classList.contains("dotted"),
      glyphWidth,
      parts,
      width: x,
    }
  })
}

// A <g> holding the legend box, with the image's top-left corner at the
// origin. The items wrap to fit the given total image width, and the box
// is only as wide as its longest row.
function buildLegend(items, imageWidth) {
  const { positions, rows } = layoutRows(
    items.map(item => item.width),
    imageWidth - 2 * LEGEND.margin - 2 * LEGEND.padX,
    LEGEND.itemGap,
  )
  const boxWidth =
    Math.max(...items.map((item, i) => positions[i].x + item.width)) +
    2 * LEGEND.padX
  const boxHeight = rows * LEGEND.rowHeight + 2 * LEGEND.padY

  const group = svgElement("g", { class: "legend" })
  group.appendChild(
    svgElement(
      "rect",
      {
        x: LEGEND.margin + 0.5,
        y: 0.5,
        width: boxWidth - 1,
        height: boxHeight - 1,
        rx: LEGEND.radius,
      },
      { fill: LEGEND.background, stroke: LEGEND.border, strokeWidth: "1px" },
    ),
  )

  items.forEach((item, i) => {
    const x = LEGEND.margin + LEGEND.padX + positions[i].x
    const middle =
      LEGEND.padY + positions[i].row * LEGEND.rowHeight + LEGEND.rowHeight / 2
    const stroke = {
      fill: "none",
      stroke: LEGEND.color,
      strokeWidth: "2px",
    }

    if (item.isSwatch) {
      group.appendChild(
        svgElement(
          "rect",
          { x: x + 1, y: middle - 6, width: 20, height: 12, rx: 2 },
          { ...stroke, strokeDasharray: item.broken ? "5 3" : "none" },
        ),
      )
    } else {
      group.appendChild(
        svgElement(
          "line",
          { x1: x, y1: middle, x2: x + item.glyphWidth, y2: middle },
          { ...stroke, strokeDasharray: item.broken ? "2 2" : "none" },
        ),
      )
    }

    for (const part of item.parts) {
      const text = svgElement(
        "text",
        { x: x + part.x, y: middle + 5 },
        { font: part.font, fill: LEGEND.color, stroke: "none" },
      )
      text.textContent = part.text
      group.appendChild(text)
    }
  })

  return { group, height: boxHeight }
}

// A standalone copy of the rendered SVG at natural size, regardless of
// the "Size" setting, with a white background and the legend in a box
// underneath. A diagram too narrow for the widest legend item is centred
// in a wider image.
function exportSvg() {
  const svg = $("diagram").querySelector("svg")
  if (!svg) return null

  const viewBox = svg.getAttribute("viewBox")?.split(/\s+/).map(Number)
  if (!viewBox || viewBox.length !== 4) return null

  const [minX, minY, diagramWidth, diagramHeight] = viewBox
  const items = legendItems()
  const width = Math.ceil(
    Math.max(
      diagramWidth,
      ...items.map(item => item.width + 2 * LEGEND.padX + 2 * LEGEND.margin),
    ),
  )
  const left = minX - (width - diagramWidth) / 2
  const legend = buildLegend(items, width)
  const height = Math.ceil(diagramHeight + legend.height + LEGEND.margin)

  const clone = svg.cloneNode(true)
  legend.group.setAttribute(
    "transform",
    `translate(${left} ${minY + diagramHeight})`,
  )
  clone.appendChild(legend.group)
  clone.setAttribute("xmlns", SVG_NS)
  clone.setAttribute("viewBox", `${left} ${minY} ${width} ${height}`)
  clone.setAttribute("width", width)
  clone.setAttribute("height", height)
  clone.style.maxWidth = "none"
  clone.style.backgroundColor = "#ffffff"

  const text =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    new XMLSerializer().serializeToString(clone)

  return { text, width, height }
}

const MAX_CANVAS_SIDE = 16000

async function svgToPng({ text, width, height }) {
  const url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" }))

  try {
    const image = new Image()
    await new Promise((resolve, reject) => {
      image.onload = resolve
      image.onerror = () => reject(new Error("the SVG could not be loaded"))
      image.src = url
    })

    const scale = Math.min(2, MAX_CANVAS_SIDE / width, MAX_CANVAS_SIDE / height)
    const canvas = document.createElement("canvas")
    canvas.width = Math.ceil(width * scale)
    canvas.height = Math.ceil(height * scale)

    const ctx = canvas.getContext("2d")
    ctx.fillStyle = "#ffffff"
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.scale(scale, scale)
    ctx.drawImage(image, 0, 0)

    const blob = await new Promise(resolve =>
      canvas.toBlob(resolve, "image/png"),
    )
    if (!blob) throw new Error("the browser could not encode a PNG this large")
    return blob
  } finally {
    URL.revokeObjectURL(url)
  }
}

const MIN_FIT_HEIGHT = 120
const WINDOW_MARGIN = 12

// Size the SVG in pixels according to the "Size" setting. The diagram is
// only ever shrunk to fit, never enlarged past its natural size.
//
// The diagram box has no height of its own, so the height to fit is the
// window's: what is left once the toolbar, the box's own padding and the
// legend are on screen with the diagram.
function sizeDiagram() {
  const box = $("diagram")
  const svg = box.querySelector("svg")
  if (!svg) return

  const viewBox = svg.getAttribute("viewBox")?.split(/\s+/).map(Number)
  if (!viewBox || viewBox.length !== 4) return

  const [, , naturalWidth, naturalHeight] = viewBox
  const mode = $("size").value
  const fitWidth = mode === "width" || mode === "window"
  const fitHeight = mode === "height" || mode === "window"
  svg.style.maxWidth = "none"

  // The second pass accounts for a scrollbar that the first one added to
  // (or removed from) the box.
  for (let pass = 0; pass < 2; pass++) {
    const style = getComputedStyle(box)
    const availableWidth =
      box.clientWidth -
      parseFloat(style.paddingLeft) -
      parseFloat(style.paddingRight)

    const top = $("results").getBoundingClientRect().top
    const bottom = box.closest("figure").getBoundingClientRect().bottom
    const chrome = bottom - top - svg.getBoundingClientRect().height
    const availableHeight = Math.max(
      MIN_FIT_HEIGHT,
      window.innerHeight - chrome - 2 * WINDOW_MARGIN,
    )

    const scale = Math.min(
      1,
      fitWidth ? availableWidth / naturalWidth : 1,
      fitHeight ? availableHeight / naturalHeight : 1,
    )
    svg.setAttribute("width", Math.floor(naturalWidth * scale))
    svg.setAttribute("height", Math.floor(naturalHeight * scale))
  }
}

async function render() {
  const direction = $("direction").value
  state.source = toMermaid(state.graph, { direction })
  $("source").value = state.source

  try {
    const { svg } = await mermaid.render(
      `program-flow-${++renderCount}`,
      state.source,
    )
    $("diagram").innerHTML = svg
    fixQuotes($("diagram"))
    sizeDiagram()
  } catch (error) {
    $("diagram").innerHTML = ""
    showError(
      `Mermaid could not render the diagram:\n${error.message}\n\nThe Mermaid source below is still available.`,
    )
  }
}

async function handleFile(file) {
  clearError()
  $("results").hidden = true

  let bytes
  try {
    bytes = new Uint8Array(await file.arrayBuffer())
  } catch (error) {
    showError(`Could not read the file: ${error.message}`)
    return
  }

  let entries
  let skipped
  try {
    ;({ entries, skipped } = entriesFromZip(bytes))
  } catch (error) {
    console.error(error)
    showError("Could not read this file as a zip.")
    return
  }

  if (entries.length === 0) {
    showError("No program files found in this zip.")
    return
  }

  const files = entries.map(e => ({
    name: programNameFromPath(e.path),
    path: e.path,
    text: e.text,
  }))

  state.graph = buildGraph(files, { skipped })
  state.baseName = file.name.replace(/\.zip$/i, "") || "program-flow"

  const inZip = [...state.graph.nodes.values()].filter(n => n.inZip).length
  const external = state.graph.nodes.size - inZip
  $("summary").textContent =
    `${pluralize(inZip, "program")} in the zip, ` +
    `${pluralize(external, "external reference")}, ` +
    `${pluralize(state.graph.edges.length, "edge")}.`

  const list = $("warnings-list")
  list.innerHTML = ""
  for (const warning of state.graph.warnings) {
    const li = document.createElement("li")
    li.textContent = warning.message
    list.appendChild(li)
  }
  $("warnings").hidden = state.graph.warnings.length === 0

  $("results").hidden = false
  await render()
}

$("file-input").addEventListener("change", event => {
  const file = event.target.files[0]
  if (file) handleFile(file)
})

const dropZone = $("drop-zone")

for (const type of ["dragenter", "dragover"]) {
  dropZone.addEventListener(type, event => {
    event.preventDefault()
    dropZone.classList.add("active")
  })
}

for (const type of ["dragleave", "drop"]) {
  dropZone.addEventListener(type, event => {
    event.preventDefault()
    dropZone.classList.remove("active")
  })
}

dropZone.addEventListener("drop", event => {
  const file = event.dataTransfer?.files?.[0]
  if (file) handleFile(file)
})

$("direction").addEventListener("change", () => {
  if (state.graph) render()
})

$("size").addEventListener("change", () => {
  sizeDiagram()
  // Fitting to the window's height only helps with the results at the top
  // of it.
  const mode = $("size").value
  if (mode === "height" || mode === "window") {
    $("results").scrollIntoView({ block: "start" })
  }
})

window.addEventListener("resize", sizeDiagram)
new ResizeObserver(sizeDiagram).observe($("diagram"))

$("copy").addEventListener("click", async () => {
  const button = $("copy")
  try {
    await navigator.clipboard.writeText(state.source)
    button.textContent = "Copied"
  } catch {
    $("source").select()
    button.textContent = "Select and copy manually"
  }
  setTimeout(() => (button.textContent = "Copy"), 1500)
})

$("download").addEventListener("click", () => {
  downloadBlob(
    new Blob([state.source], { type: "text/plain" }),
    `${state.baseName}.mmd`,
  )
})

$("download-svg").addEventListener("click", () => {
  const exported = exportSvg()
  if (!exported) return
  downloadBlob(
    new Blob([exported.text], { type: "image/svg+xml" }),
    `${state.baseName}.svg`,
  )
})

$("download-png").addEventListener("click", async () => {
  const exported = exportSvg()
  if (!exported) return
  clearError()
  try {
    downloadBlob(await svgToPng(exported), `${state.baseName}.png`)
  } catch (error) {
    showError(`Could not create the PNG: ${error.message}.`)
  }
})
