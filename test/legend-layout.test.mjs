import { test } from "node:test"
import assert from "node:assert/strict"
import { layoutRows } from "../res/js/src/legend-layout.mjs"

test("items that fit share one row, separated by the gap", () => {
  assert.deepEqual(layoutRows([10, 20, 30], 100, 5), {
    positions: [
      { row: 0, x: 0 },
      { row: 0, x: 15 },
      { row: 0, x: 40 },
    ],
    rows: 1,
  })
})

test("an item that would overflow starts a new row", () => {
  // 10 + 5 + 20 = 35 fits in 40; adding 30 at x=40 does not.
  assert.deepEqual(layoutRows([10, 20, 30, 5], 40, 5), {
    positions: [
      { row: 0, x: 0 },
      { row: 0, x: 15 },
      { row: 1, x: 0 },
      { row: 1, x: 35 },
    ],
    rows: 2,
  })
})

test("an item that exactly fills the row stays on it", () => {
  assert.deepEqual(layoutRows([10, 25], 40, 5).positions, [
    { row: 0, x: 0 },
    { row: 0, x: 15 },
  ])
})

test("an item wider than the row gets a row to itself", () => {
  assert.deepEqual(layoutRows([50, 10, 50], 40, 5), {
    positions: [
      { row: 0, x: 0 },
      { row: 1, x: 0 },
      { row: 2, x: 0 },
    ],
    rows: 3,
  })
})

test("no items means no rows", () => {
  assert.deepEqual(layoutRows([], 40, 5), { positions: [], rows: 0 })
})
