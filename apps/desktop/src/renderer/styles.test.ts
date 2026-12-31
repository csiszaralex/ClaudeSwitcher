import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'styles.css'), 'utf8')

/** A palette variable's `#rrggbb` as its three channels, 0 to 1. */
function channels(variable: string): number[] {
  const hex = new RegExp(`^\\s*${variable}:\\s*#([0-9a-f]{6})\\s*;`, 'im').exec(css)?.[1]
  if (hex === undefined) throw new Error(`no ${variable} in styles.css`)
  return [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
}

/** The relative luminance of WCAG 2. */
function luminance(variable: string): number {
  const [red = 0, green = 0, blue = 0] = channels(variable).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

function contrast(one: string, other: string): number {
  const [dark = 0, light = 0] = [luminance(one), luminance(other)].sort((a, b) => a - b)
  return (light + 0.05) / (dark + 0.05)
}

describe('the palette', () => {
  // WCAG 2 AA for text of this size.
  it.each(['--text', '--text-dim', '--text-faint', '--danger'])('%s is readable on every background', (text) => {
    for (const background of ['--bg', '--panel', '--raised']) expect(contrast(text, background)).toBeGreaterThanOrEqual(4.5)
  })
})
