// Flow items of known widths, left to right, into rows no wider than
// maxWidth. An item wider than maxWidth gets a row to itself. Returns one
// { row, x } per item (in order) and the number of rows used.
export function layoutRows(widths, maxWidth, gap) {
  const positions = []
  let row = 0
  let x = 0

  for (const width of widths) {
    if (x > 0 && x + width > maxWidth) {
      row++
      x = 0
    }
    positions.push({ row, x })
    x += width + gap
  }

  return { positions, rows: widths.length === 0 ? 0 : row + 1 }
}
