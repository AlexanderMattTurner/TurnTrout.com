// skipcq: JS-W1028
import React from "react"

import { type Sprite, SPRITE_CLASSES, winterPond } from "./holidaySprites"

// One unit is one pixel of the pond's art, which is three pixels of the video.
const GRID_SIZE = 128

type Point = readonly [x: number, y: number]
type Glow = Readonly<{ center: Point; radius: number }>

/** Strung along the castle's battlements and on the firs beside it. */
const SMALL_BULB_SIZE = 1
const SMALL_BULBS = {
  red: [
    [26, 21],
    [37, 20],
    [48, 21],
    [22, 29],
    [23, 38],
    [52, 33],
  ],
  green: [
    [29, 22],
    [40, 20],
    [21, 32],
    [51, 36],
  ],
  orange: [
    [32, 21],
    [42, 21],
    [24, 34],
    [53, 38],
  ],
  blue: [
    [34, 20],
    [45, 22],
    [20, 36],
  ],
} as const satisfies Record<string, readonly Point[]>

type BulbColor = keyof typeof SMALL_BULBS

/** In the shrubs in front of the pond. */
const LARGE_BULB_SIZE = 2
const LARGE_BULBS: Readonly<Record<BulbColor, readonly Point[]>> = {
  red: [
    [79, 108],
    [91, 107],
    [103, 103],
    [115, 100],
  ],
  green: [
    [83, 105],
    [94, 101],
    [107, 99],
    [119, 95],
  ],
  orange: [
    [85, 110],
    [97, 105],
    [110, 104],
    [120, 101],
  ],
  blue: [
    [88, 103],
    [100, 98],
    [112, 94],
  ],
}
const LARGE_BULB_GLOW_RADIUS = 2.9

const STAR_GLOW: Glow = { center: [37.5, 11.5], radius: 5 }
const WINDOW_GLOWS: readonly Glow[] = [
  { center: [29.5, 26.5], radius: 2.6 },
  { center: [45.5, 26.5], radius: 2.6 },
  { center: [37.5, 25], radius: 2.6 },
  { center: [30.5, 35], radius: 2.6 },
  { center: [46.5, 34.5], radius: 2.6 },
]
const GLOW_CORE_RATIO = 0.62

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

/** Draws the grid pixels whose centers lie within a circle, one run per row. */
function discPath({ center: [centerX, centerY], radius }: Glow): string {
  const rows = Array.from(
    { length: Math.ceil(2 * radius) + 1 },
    (_, index) => Math.floor(centerY - radius) + index,
  )
  return rows
    .map((y) => {
      const halfWidth = Math.sqrt(Math.max(0, radius ** 2 - (y + 0.5 - centerY) ** 2))
      const left = Math.ceil(centerX - halfWidth - 0.5)
      const right = Math.floor(centerX + halfWidth - 0.5) + 1
      return right > left && halfWidth > 0 ? pixelBlock(left, y, right - left, 1) : ""
    })
    .join("")
}

/** Renders light that falls off in two flat steps, to match the pixel art. */
function renderGlow(glows: readonly Glow[]) {
  const cores = glows.map(({ center, radius }) => ({ center, radius: GLOW_CORE_RATIO * radius }))
  return [glows, cores].map((discs, index) => (
    <path key={index} className="pond-glow" d={discs.map(discPath).join("")} />
  ))
}

function bulbPath(bulbs: readonly Point[], size: number): string {
  return bulbs.map(([x, y]) => pixelBlock(x, y, size, size)).join("")
}

/** Renders one group per color, so that each color twinkles as a group. */
function renderBulbs() {
  return (Object.keys(SMALL_BULBS) as BulbColor[]).map((color) => {
    const large = LARGE_BULBS[color]
    const glows = large.map(([x, y]) => ({
      center: [x + LARGE_BULB_SIZE / 2, y + LARGE_BULB_SIZE / 2] as const,
      radius: LARGE_BULB_GLOW_RADIUS,
    }))
    return (
      <g key={color} className={`holiday-bulbs holiday-bulbs-${color}`}>
        {renderGlow(glows)}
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
    <g className="pond-star-light">{renderGlow([STAR_GLOW])}</g>
    <g className="pond-window-light">{renderGlow(WINDOW_GLOWS)}</g>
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
