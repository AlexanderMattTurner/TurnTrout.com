// skipcq: JS-W1028
import React from "react"

/** A cell on the pond's pixel-art grid: one unit is four pixels of the 384px-wide video. */
type Point = readonly [x: number, y: number]

const GRID_SIZE = 96
const viewBox = `0 0 ${GRID_SIZE} ${GRID_SIZE}`

const TREE_CENTER_X = 56
const TREE_TOP_Y = 15
// Distance from the trunk to the edge of the foliage, one entry per pixel row.
const TREE_ROW_HALF_WIDTHS = [
  0, 1, 1, 2, 3, 4, 2, 3, 4, 5, 6, 7, 4, 5, 6, 7, 8, 9, 6, 7, 8, 9, 10, 11,
] as const
const TREE_BULBS: readonly Point[] = [
  [54, 19],
  [57, 21],
  [53, 24],
  [59, 25],
  [55, 27],
  [51, 30],
  [57, 31],
  [62, 32],
  [47, 36],
  [53, 35],
  [59, 36],
  [64, 37],
]

// The string runs from the castle to the treetop, then along the pond's front rim.
const CASTLE_STRING_BULBS: readonly Point[] = [
  [33, 17],
  [37, 20],
  [41, 22],
  [45, 21],
  [50, 18],
]
const RIM_BULBS: readonly Point[] = [
  [3, 67],
  [8, 72],
  [14, 76],
  [21, 79],
  [28, 81],
  [36, 82],
  [44, 82],
  [52, 82],
  [60, 81],
  [68, 79],
  [75, 76],
  [82, 73],
  [88, 68],
]

const BULB_COLORS = ["red", "gold", "blue", "pink"] as const

// Pixels are drawn as paths because the site styles every `<rect>` for Mermaid.
function pixelBlock(x: number, y: number, width: number, height: number): string {
  return `M${x} ${y}h${width}v${height}h${-width}z`
}

const foliagePath = TREE_ROW_HALF_WIDTHS.map((halfWidth, row) =>
  pixelBlock(TREE_CENTER_X - halfWidth, TREE_TOP_Y + row, 2 * halfWidth + 1, 1),
).join("")

const foliageShadowPath = TREE_ROW_HALF_WIDTHS.map((halfWidth, row) => {
  const shadowWidth = Math.ceil(halfWidth / 2)
  return pixelBlock(TREE_CENTER_X + halfWidth + 1 - shadowWidth, TREE_TOP_Y + row, shadowWidth, 1)
}).join("")

const trunkPath = pixelBlock(TREE_CENTER_X - 1, TREE_TOP_Y + TREE_ROW_HALF_WIDTHS.length, 3, 5)

const starPath =
  pixelBlock(TREE_CENTER_X, TREE_TOP_Y - 4, 1, 5) +
  pixelBlock(TREE_CENTER_X - 2, TREE_TOP_Y - 2, 5, 1) +
  pixelBlock(TREE_CENTER_X - 1, TREE_TOP_Y - 3, 3, 3)

/** Renders one path per color, so that each color twinkles as a group. */
function renderBulbs(bulbs: readonly Point[]) {
  return BULB_COLORS.map((color, colorIndex) => (
    <path
      key={color}
      className={`holiday-bulbs holiday-bulbs-${color}`}
      d={bulbs
        .filter((_, bulbIndex) => bulbIndex % BULB_COLORS.length === colorIndex)
        .map(([x, y]) => pixelBlock(x, y, 2, 2))
        .join("")}
    />
  ))
}

function wirePoints(bulbs: readonly Point[]): string {
  return bulbs.map(([x, y]) => `${x + 1},${y}`).join(" ")
}

export const christmasTree = (
  <svg id="christmas-tree" className="holiday-art" viewBox={viewBox} aria-hidden="true">
    <path className="tree-trunk" d={trunkPath} />
    <path className="tree-foliage" d={foliagePath} />
    <path className="tree-shadow" d={foliageShadowPath} />
    <path className="tree-star" d={starPath} />
    {renderBulbs(TREE_BULBS)}
  </svg>
)

export const christmasLights = (
  <svg id="christmas-lights" className="holiday-art" viewBox={viewBox} aria-hidden="true">
    <polyline className="light-wire" points={`28,12 ${wirePoints(CASTLE_STRING_BULBS)} 55,14`} />
    <polyline className="light-wire" points={wirePoints(RIM_BULBS)} />
    {renderBulbs([...CASTLE_STRING_BULBS, ...RIM_BULBS])}
  </svg>
)

export const snowfall = (
  <div id="snowfall" className="no-select" aria-hidden="true">
    <span className="snow-layer snow-far" />
    <span className="snow-layer snow-middle" />
    <span className="snow-layer snow-near" />
  </div>
)
