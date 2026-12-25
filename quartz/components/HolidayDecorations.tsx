// skipcq: JS-W1028
import React from "react"

import {
  castleSnow,
  christmasTree,
  floes,
  islandSnow,
  shrubSnow,
  type Sprite,
  SPRITE_CLASSES,
} from "./holidaySprites"

// One unit is one pixel of the pond's art, which is three pixels of the video.
const GRID_SIZE = 128

type Point = readonly [x: number, y: number]

const SHRUB_BULB_SIZE = 2
const SHRUB_BULBS: readonly Point[] = [
  // Beside the castle
  [21, 33],
  [23, 36],
  [20, 37],
  [22, 40],
  [51, 35],
  [52, 38],
  [50, 40],
  // In front of the pond
  [80, 107],
  [84, 110],
  [86, 104],
  [90, 108],
  [93, 101],
  [96, 105],
  [100, 100],
  [101, 104],
  [106, 97],
  [107, 103],
  [112, 93],
  [113, 100],
  [118, 92],
  [118, 98],
]

const TREE_BULB_SIZE = 1
const TREE_BULBS: readonly Point[] = [
  [64, 83],
  [63, 85],
  [65, 86],
  [62, 88],
  [66, 88],
  [61, 89],
  [64, 89],
]

const BULB_COLORS = ["red", "gold", "blue", "pink"] as const

// Pixels are drawn as paths because the site styles every `<rect>` for Mermaid.
function pixelBlock(x: number, y: number, width: number, height: number): string {
  return `M${x} ${y}h${width}v${height}h${-width}z`
}

/** Draws every horizontal run of one character in a sprite. */
function spritePath({ x, y, rows }: Sprite, character: string): string {
  return rows
    .flatMap((row, rowIndex) =>
      [...row.matchAll(/(.)\1*/g)]
        .filter(([run]) => run.startsWith(character))
        .map((match) => pixelBlock(x + match.index, y + rowIndex, match[0].length, 1)),
    )
    .join("")
}

/** Renders one path per color, so the page carries few elements. */
function renderSprites(sprites: readonly Sprite[]) {
  return Object.entries(SPRITE_CLASSES).map(([character, className]) => {
    const path = sprites.map((sprite) => spritePath(sprite, character)).join("")
    return path && <path key={className} className={className} d={path} />
  })
}

/** Renders one path per color, so that each color twinkles as a group. */
function renderBulbs(bulbs: readonly Point[], size: number) {
  return BULB_COLORS.map((color, colorIndex) => (
    <path
      key={color}
      className={`holiday-bulbs holiday-bulbs-${color}`}
      d={bulbs
        .filter((_, bulbIndex) => bulbIndex % BULB_COLORS.length === colorIndex)
        .map(([x, y]) => pixelBlock(x, y, size, size))
        .join("")}
    />
  ))
}

export const pondDecorations = (
  <svg id="pond-decorations" viewBox={`0 0 ${GRID_SIZE} ${GRID_SIZE}`} aria-hidden="true">
    {renderSprites([castleSnow, islandSnow, shrubSnow, ...floes])}
    {renderBulbs(SHRUB_BULBS, SHRUB_BULB_SIZE)}
    <g id="christmas-tree">
      {renderSprites([christmasTree])}
      {renderBulbs(TREE_BULBS, TREE_BULB_SIZE)}
    </g>
  </svg>
)

export const snowfall = (
  <div id="snowfall" className="no-select" aria-hidden="true">
    <span className="snow-layer snow-far" />
    <span className="snow-layer snow-middle" />
    <span className="snow-layer snow-near" />
  </div>
)
