import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import { strToU8, zipSync } from "fflate"

const root = process.cwd()
const bundleBuilt = fs.existsSync(path.join(root, "res/js/bundle.js"))

let chromium = null
try {
  ;({ chromium } = await import("playwright"))
} catch {
  // Playwright is optional; the tests below are skipped without it.
}

const skip = !chromium
  ? "playwright is not installed"
  : !bundleBuilt
    ? "run pnpm build first"
    : false

const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
}

function serve() {
  const server = http.createServer((req, res) => {
    const file = path.join(root, req.url === "/" ? "index.html" : req.url)
    try {
      res.setHeader("content-type", TYPES[path.extname(file)] ?? "text/plain")
      res.end(fs.readFileSync(file))
    } catch {
      res.statusCode = 404
      res.end()
    }
  })
  return new Promise(resolve =>
    server.listen(0, "127.0.0.1", () =>
      resolve({ server, url: `http://127.0.0.1:${server.address().port}/` }),
    ),
  )
}

const EXPECTED_SOURCE = [
  "flowchart TD",
  '    n0["Clearer Thinking | Report Errors"]:::external',
  '    n1["program_a"]',
  '    n2["program_b"]',
  "    n1 --> n0",
  "    n1 --> n2",
  "    n2 -. switch .-> n1",
  "    classDef external stroke-dasharray: 5 5",
].join("\n")

test(
  "uploading a zip renders a diagram and the Mermaid source",
  { skip },
  async () => {
    const zip = zipSync({
      "my_programs/program_a": strToU8(
        "Hello, world!\n*question: How are you today?\n*program: program_b\n*program: Clearer Thinking | Report Errors\n",
      ),
      "my_programs/program_b": strToU8("Welcome!\r\n*switch: program_a\r\n"),
    })

    const { server, url } = await serve()
    const browser = await chromium.launch()

    try {
      const page = await browser.newPage({
        viewport: { width: 390, height: 800 },
      })
      const errors = []
      page.on("pageerror", e => errors.push(e.message))
      await page.goto(url)

      await page.setInputFiles("#file-input", {
        name: "my_programs.zip",
        mimeType: "application/zip",
        buffer: Buffer.from(zip),
      })

      await page.waitForSelector("#diagram svg")

      const labels = await page.$$eval("#diagram g.node text", els =>
        els
          .map(e =>
            [...e.querySelectorAll("tspan.row")]
              .map(r => r.textContent)
              .join(" "),
          )
          .sort(),
      )
      assert.deepEqual(labels, [
        "Clearer Thinking | Report Errors",
        "program_a",
        "program_b",
      ])

      assert.equal(await page.inputValue("#source"), EXPECTED_SOURCE)
      assert.equal(
        await page.textContent("#summary"),
        "2 programs in the zip, 1 external reference, 3 edges.",
      )
      assert.match(
        await page.textContent("#warnings-list"),
        /"Clearer Thinking \| Report Errors" is referenced by program_a but is not in the zip\./,
      )

      assert.equal(
        await page.inputValue("#size"),
        "width",
        "fit width is the default size",
      )

      await page.selectOption("#direction", "LR")
      await page.waitForFunction(() =>
        document.getElementById("source").value.startsWith("flowchart LR"),
      )

      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth,
      )
      assert.equal(overflow, false, "page should not scroll horizontally")
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
      server.close()
    }
  },
)

async function clickDownload(page, selector) {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.click(selector),
  ])
  return {
    name: download.suggestedFilename(),
    bytes: fs.readFileSync(await download.path()),
  }
}

test("the diagram can be downloaded as SVG and PNG", { skip }, async () => {
  const zip = zipSync({
    "my_programs/program_a": strToU8("*program: program_b\n"),
    "my_programs/program_b": strToU8("Welcome!\n"),
  })

  const { server, url } = await serve()
  const browser = await chromium.launch()

  try {
    const page = await browser.newPage()
    await page.goto(url)
    await page.setInputFiles("#file-input", {
      name: "my_programs.zip",
      mimeType: "application/zip",
      buffer: Buffer.from(zip),
    })
    await page.waitForSelector("#diagram svg")

    const svg = await clickDownload(page, "#download-svg")
    assert.equal(svg.name, "my_programs.svg")
    const svgText = svg.bytes.toString("utf8")
    assert.ok(svgText.startsWith('<?xml version="1.0" encoding="UTF-8"?>'))
    assert.match(svgText, /<svg[^>]* xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
    assert.match(svgText, /<svg[^>]* width="\d+"[^>]* height="\d+"/)
    assert.ok(svgText.includes("program_a") && svgText.includes("program_b"))
    assert.ok(!svgText.includes("<foreignObject"), "labels must be SVG text")

    // The legend is drawn under the diagram, which is too narrow to hold
    // it on one row, so it wraps and the image grows taller.
    for (const text of [
      "program in the zip",
      "referenced, not in the zip",
      "*program:",
      "call",
      "*switch:",
      "transfer",
    ]) {
      assert.ok(svgText.includes(`>${text}</text>`), `legend text "${text}"`)
    }
    const shown = await page.$eval("#diagram svg", el =>
      el.getAttribute("viewBox").split(/\s+/).map(Number),
    )
    const exported = svgText
      .match(/<svg[^>]* viewBox="([^"]+)"/)[1]
      .split(/\s+/)
      .map(Number)
    assert.ok(exported[2] >= shown[2], "export is at least as wide")
    assert.ok(
      exported[3] >= shown[3] + 4 * 22,
      "export is taller by at least four legend rows",
    )
    const legendRight = await page.evaluate(text => {
      const holder = document.createElement("div")
      holder.innerHTML = text.slice(text.indexOf("<svg"))
      document.body.appendChild(holder)
      const svg = holder.querySelector("svg")
      const right = Math.max(
        ...[...svg.querySelectorAll("g.legend text")].map(
          el => el.getBoundingClientRect().right,
        ),
      )
      const edge = svg.getBoundingClientRect().right
      const box = svg.querySelector("g.legend rect").getBoundingClientRect()
      holder.remove()
      return { right, edge, boxRight: box.right }
    }, svgText)
    assert.ok(
      legendRight.right <= legendRight.boxRight &&
        legendRight.boxRight <= legendRight.edge,
      "legend text stays inside its box, and the box inside the image",
    )
    assert.ok(
      legendRight.boxRight - legendRight.right < 40,
      "the legend box hugs its contents",
    )

    const png = await clickDownload(page, "#download-png")
    assert.equal(png.name, "my_programs.png")
    assert.deepEqual(
      [...png.bytes.subarray(0, 8)],
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      "PNG signature",
    )
    assert.ok(png.bytes.length > 1000)
    // IHDR width and height: the PNG is the exported SVG at 2x.
    assert.equal(png.bytes.readUInt32BE(16), Math.ceil(exported[2]) * 2)
    assert.equal(png.bytes.readUInt32BE(20), Math.ceil(exported[3]) * 2)

    const mmd = await clickDownload(page, "#download")
    assert.equal(mmd.name, "my_programs.mmd")
    assert.ok(mmd.bytes.toString("utf8").startsWith("flowchart TD\n"))
  } finally {
    await browser.close()
    server.close()
  }
})

test(
  "the Size setting fits the diagram to the width or the window",
  { skip },
  async () => {
    // A chain of 40 programs: far taller than the window top-to-bottom and
    // far wider than the page left-to-right.
    const files = {}
    for (let i = 0; i < 40; i++) {
      files[`chain/step_${String(i).padStart(2, "0")}`] = strToU8(
        i < 39 ? `*program: step_${String(i + 1).padStart(2, "0")}\n` : "End\n",
      )
    }

    const { server, url } = await serve()
    const browser = await chromium.launch()

    try {
      const page = await browser.newPage({
        viewport: { width: 1000, height: 700 },
      })
      await page.goto(url)
      await page.setInputFiles("#file-input", {
        name: "chain.zip",
        mimeType: "application/zip",
        buffer: Buffer.from(zipSync(files)),
      })
      await page.waitForSelector("#diagram svg")

      const measure = async mode => {
        await page.selectOption("#size", mode)
        return page.evaluate(() => {
          const box = document.getElementById("diagram")
          const svg = box.querySelector("svg")
          const rect = svg.getBoundingClientRect()
          const [, , width, height] = svg
            .getAttribute("viewBox")
            .split(/\s+/)
            .map(Number)
          return {
            natural: { width, height },
            shown: { width: rect.width, height: rect.height },
            scrollsX: box.scrollWidth > box.clientWidth,
            top: document.getElementById("results").getBoundingClientRect().top,
            bottom: box.closest("figure").getBoundingClientRect().bottom,
            windowHeight: window.innerHeight,
          }
        })
      }
      // Both sides are scaled by the same factor, to within the pixel that
      // rounding each side down can cost.
      const sameShape = m => {
        const scale = Math.max(
          m.shown.width / m.natural.width,
          m.shown.height / m.natural.height,
        )
        return (
          Math.abs(m.shown.width - m.natural.width * scale) <= 1 &&
          Math.abs(m.shown.height - m.natural.height * scale) <= 1
        )
      }

      // Top to bottom: tall and narrow.
      let m = await measure("actual")
      assert.ok(m.natural.height > 2 * m.windowHeight, "chain is tall")
      assert.ok(Math.abs(m.shown.height - m.natural.height) <= 1)
      assert.ok(Math.abs(m.shown.width - m.natural.width) <= 1)

      m = await measure("width")
      assert.ok(
        Math.abs(m.shown.width - m.natural.width) <= 1,
        "a diagram narrower than the page is not enlarged",
      )

      for (const mode of ["height", "window"]) {
        m = await measure(mode)
        assert.ok(m.top >= 0, `${mode}: results start inside the window`)
        assert.ok(
          m.bottom <= m.windowHeight,
          `${mode}: toolbar, diagram and legend fit in the window`,
        )
        assert.ok(
          m.shown.height > m.windowHeight / 2,
          `${mode}: uses the height`,
        )
        assert.ok(sameShape(m), `${mode}: keeps the aspect ratio`)
        assert.equal(m.scrollsX, false)
      }

      // Left to right: wide and short.
      await page.selectOption("#direction", "LR")
      await page.waitForFunction(() =>
        document.getElementById("source").value.startsWith("flowchart LR"),
      )

      m = await measure("actual")
      assert.ok(m.natural.width > 2 * 1000, "chain is wide")
      assert.equal(m.scrollsX, true)

      m = await measure("height")
      assert.ok(
        Math.abs(m.shown.height - m.natural.height) <= 1,
        "a diagram shorter than the window is not enlarged",
      )
      assert.equal(m.scrollsX, true, "fit height scrolls sideways")

      for (const mode of ["width", "window"]) {
        m = await measure(mode)
        assert.equal(m.scrollsX, false, `${mode}: no sideways scrolling`)
        assert.ok(m.shown.width > 800, `${mode}: uses the width`)
        assert.ok(sameShape(m), `${mode}: keeps the aspect ratio`)
      }

      // Fit modes follow the window.
      await page.setViewportSize({ width: 600, height: 700 })
      await page.waitForFunction(
        () =>
          document.querySelector("#diagram svg").getBoundingClientRect().width <
          600,
      )
      m = await measure("window")
      assert.equal(m.scrollsX, false, "refits after the window narrows")
    } finally {
      await browser.close()
      server.close()
    }
  },
)

test("a non-zip file shows an error", { skip }, async () => {
  const { server, url } = await serve()
  const browser = await chromium.launch()

  try {
    const page = await browser.newPage()
    await page.goto(url)
    await page.setInputFiles("#file-input", {
      name: "notes.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("not a zip"),
    })
    await page.waitForSelector("#error:not([hidden])")
    assert.equal(
      await page.textContent("#error"),
      "Could not read this file as a zip.",
    )
  } finally {
    await browser.close()
    server.close()
  }
})
