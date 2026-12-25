// skipcq: JS-W1028
import React from "react"

import { type Sprite, SPRITE_CLASSES, winterPond } from "./holidaySprites"

// One unit is one pixel of the pond's art, which is three pixels of the video.
const GRID_SIZE = 128

type Point = readonly [x: number, y: number]

/** Strung along the castle's battlements and on the firs beside it. */
const SMALL_BULB_SIZE = 1
const SMALL_BULBS = {
  red: [
    [27, 22],
    [43, 22],
    [22, 34],
    [53, 41],
  ],
  green: [
    [31, 22],
    [47, 22],
    [21, 37],
  ],
  orange: [
    [35, 20],
    [23, 39],
    [52, 37],
  ],
  blue: [
    [39, 20],
    [20, 41],
    [51, 40],
  ],
} as const satisfies Record<string, readonly Point[]>

type BulbColor = keyof typeof SMALL_BULBS

/** In the shrubs in front of the pond, whose leaves would hide green bulbs. */
const LARGE_BULB_SIZE = 2
const LARGE_BULBS: Readonly<Record<BulbColor, readonly Point[]>> = {
  red: [
    [80, 108],
    [94, 100],
    [98, 104],
    [112, 93],
    [116, 99],
  ],
  green: [],
  orange: [
    [85, 103],
    [103, 97],
    [120, 94],
  ],
  blue: [
    [89, 107],
    [107, 103],
  ],
}

// Pixels are drawn as paths because the site styles every `<rect>` for Mermaid.
function pixelBlock(x: number, y: number, width: number, height: number): string {
  return `M${x} ${y}h${width}v${height}h${-width}z`
}

/** Draws every horizontal run of one character in a sprite. */
function spritePath({ y, rows }: Sprite, character: string): string {
  return rows
    .flatMap((row, rowIndex) =>
      [...row.matchAll(/(.)\1*/g)]
        .filter(([run]) => run.startsWith(character))
        .map((match) => pixelBlock(match.index, y + rowIndex, match[0].length, 1)),
    )
    .join("")
}

/** Renders one path per color, so the page carries few elements. */
function renderSprite(sprite: Sprite) {
  return Object.entries(SPRITE_CLASSES).map(([character, className]) => (
    <path key={className} className={className} d={spritePath(sprite, character)} />
  ))
}

function bulbPath(bulbs: readonly Point[], size: number): string {
  return bulbs.map(([x, y]) => pixelBlock(x, y, size, size)).join("")
}

/** Renders one group per color, so that each color twinkles as a group. */
function renderBulbs() {
  return (Object.keys(SMALL_BULBS) as BulbColor[]).map((color) => {
    const large = LARGE_BULBS[color]
    return (
      <g key={color} className={`holiday-bulbs holiday-bulbs-${color}`}>
        <path
          d={bulbPath(large, LARGE_BULB_SIZE) + bulbPath(SMALL_BULBS[color], SMALL_BULB_SIZE)}
        />
        <path className="holiday-bulb-highlight" d={bulbPath(large, 1)} />
      </g>
    )
  })
}

export const pondDecorations = (
  <svg id="pond-decorations" viewBox={`0 0 ${GRID_SIZE} ${GRID_SIZE}`} aria-hidden="true">
    {renderSprite(winterPond)}
    {renderBulbs()}
  </svg>
)

export const snowfall = (
  <div id="snowfall" className="no-select" aria-hidden="true">
    <span className="snow-layer snow-far" />
    <span className="snow-layer snow-middle" />
    <span className="snow-layer snow-near" />
  </div>
)
