// PROTOTYPE-ONLY: packed from authored animation frames
const expandRows = (runs: readonly (readonly [value: number, count: number])[]): readonly number[] =>
  runs.flatMap(([value, count]) => Array.from({ length: count }, () => value));

export const HERO_SHEET = {
  image: '/characters/hero-sheet.png',
  normalImage: '/characters/hero-normal-sheet.png',
  aoImage: '/characters/hero-ao-sheet.png',
  frameW: 34,
  frameH: 102,
  cols: 60,
  dirs: ['S'],
  walkFrames: 10,
  idleFrames: 210,
  fps: 10,
  // Fallback for the lowest opaque row. Actual anchor.y is selected per frame:
  // (maxOpaqueY[frame] + 1) / frameH, so the feet land exactly at sprite.y.
  anchor: { x: 0.5539, y: 0.9019607843137255 },
  // Measured from alpha > 0 in hero-sheet.png (0-based row inside each frame).
  walkMaxOpaqueY: [88, 89, 89, 90, 90, 90, 88, 88, 89, 90],
  idleMaxOpaqueY: expandRows([
    [88, 13],
    [89, 48],
    [90, 24],
    [91, 6],
    [90, 18],
    [89, 16],
    [88, 36],
    [89, 19],
    [90, 29],
    [88, 1],
  ]),
} as const;
