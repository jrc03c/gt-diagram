import { test } from "node:test"
import assert from "node:assert/strict"
import { strToU8, zipSync } from "fflate"
import { entriesFromZip, fixZipName } from "../res/js/src/zip-entries.mjs"

// Clear general-purpose bit 11 (UTF-8 names) in every local file header
// (PK\3\4, flags at offset 6) and central directory entry (PK\1\2, flags at
// offset 8), which is how GuidedTrack's zips arrive.
function clearUtf8Flags(zip) {
  const out = new Uint8Array(zip)
  for (let i = 0; i + 3 < out.length; i++) {
    if (out[i] !== 0x50 || out[i + 1] !== 0x4b) continue
    if (out[i + 2] === 0x03 && out[i + 3] === 0x04) out[i + 7] &= ~0x08
    if (out[i + 2] === 0x01 && out[i + 3] === 0x02) out[i + 9] &= ~0x08
  }
  return out
}

test("fixZipName repairs Latin-1 mis-decoded UTF-8", () => {
  assert.equal(fixZipName("@aâ\u0088\u0095b"), "@a∕b")
})

test("fixZipName leaves ASCII and genuine Unicode alone", () => {
  assert.equal(fixZipName("plain/name - public"), "plain/name - public")
  assert.equal(fixZipName("@a∕b"), "@a∕b")
})

test("fixZipName leaves genuine Latin-1 text that is not valid UTF-8 alone", () => {
  assert.equal(fixZipName("café"), "café")
})

test("entriesFromZip returns each file's path and UTF-8 text", () => {
  const zip = zipSync({
    "my_programs/program_a": strToU8("Hello\n*program: program_b\n"),
    "my_programs/program_b": strToU8("Welcome! é\n"),
  })
  const { entries, skipped } = entriesFromZip(zip)
  assert.deepEqual(
    entries.sort((a, b) => (a.path < b.path ? -1 : 1)),
    [
      { path: "my_programs/program_a", text: "Hello\n*program: program_b\n" },
      { path: "my_programs/program_b", text: "Welcome! é\n" },
    ],
  )
  assert.deepEqual(skipped, [])
})

test("entriesFromZip repairs names when the UTF-8 flag is not set", () => {
  const zip = clearUtf8Flags(zipSync({ "z/@jrc03c∕show-error": strToU8("x") }))
  const { entries } = entriesFromZip(zip)
  assert.deepEqual(
    entries.map(e => e.path),
    ["z/@jrc03c∕show-error"],
  )
})

test("entriesFromZip skips directories, __MACOSX and dotfiles", () => {
  const zip = zipSync({
    "z/": new Uint8Array(0),
    "z/real": strToU8("ok"),
    "__MACOSX/z/._real": strToU8("junk"),
    "z/.DS_Store": strToU8("junk"),
  })
  const { entries, skipped } = entriesFromZip(zip)
  assert.deepEqual(entries, [{ path: "z/real", text: "ok" }])
  assert.deepEqual(
    skipped.sort((a, b) => (a.path < b.path ? -1 : 1)),
    [
      { path: "__MACOSX/z/._real", reason: "macOS metadata" },
      { path: "z/.DS_Store", reason: "hidden file" },
    ],
  )
})

test("entriesFromZip strips a leading byte-order mark from file text", () => {
  const zip = zipSync({ "z/p": strToU8("﻿*program: q\n") })
  assert.equal(entriesFromZip(zip).entries[0].text, "*program: q\n")
})

test("entriesFromZip throws on data that is not a zip", () => {
  assert.throws(() => entriesFromZip(strToU8("this is not a zip file")))
})

// A zip whose entries carry their sizes in a Zip64 extra field (the 32-bit
// size fields hold 0xFFFFFFFF) but which has no Zip64 end-of-central-directory
// record. rubyzip 3 writes small archives this way, and so does GuidedTrack.
function zip64ExtraZip(files) {
  const u16 = n => [n & 0xff, n >>> 8]
  const u32 = n => [...u16(n & 0xffff), ...u16(n >>> 16)]
  const u64 = n => [...u32(n), ...u32(0)]
  const locals = []
  const central = []
  let offset = 0

  for (const [name, text] of Object.entries(files)) {
    const nameBytes = strToU8(name)
    const data = strToU8(text)
    const extra = [
      ...u16(1),
      ...u16(16),
      ...u64(data.length),
      ...u64(data.length),
    ]
    const common = [
      ...u16(45), // version needed
      ...u16(0), // flags
      ...u16(0), // method: stored
      ...u32(0), // time and date
      ...u32(0), // crc-32 (not checked by fflate)
      ...u32(0xffffffff), // compressed size: see extra field
      ...u32(0xffffffff), // uncompressed size: see extra field
      ...u16(nameBytes.length),
      ...u16(extra.length),
    ]
    const local = [
      ...u32(0x04034b50),
      ...common,
      ...nameBytes,
      ...extra,
      ...data,
    ]
    central.push(
      ...u32(0x02014b50),
      ...u16(0x0334), // version made by
      ...common,
      ...u16(0), // comment length
      ...u16(0), // disk number
      ...u16(0), // internal attributes
      ...u32(0), // external attributes
      ...u32(offset),
      ...nameBytes,
      ...extra,
    )
    locals.push(...local)
    offset += local.length
  }

  const count = Object.keys(files).length
  return Uint8Array.from([
    ...locals,
    ...central,
    ...u32(0x06054b50),
    ...u16(0),
    ...u16(0),
    ...u16(count),
    ...u16(count),
    ...u32(central.length),
    ...u32(offset),
    ...u16(0),
  ])
}

test("entriesFromZip reads sizes from Zip64 extra fields without a Zip64 end record", () => {
  const zip = zip64ExtraZip({ "z/a": "*program: b\n", "z/b": "Hello\n" })
  assert.deepEqual(entriesFromZip(zip).entries, [
    { path: "z/a", text: "*program: b\n" },
    { path: "z/b", text: "Hello\n" },
  ])
})
