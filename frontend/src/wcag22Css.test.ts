// P-44b (#955): the text floor. No stylesheet sets a font size below 11 px (rem counted at the
// browser default of 16 px; em is relative to its parent and is not judged here). A source
// scan in the node environment, like components/rawTableGuard.test.ts.
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const FLOOR_PX = 11

/** The 1-based lines of a stylesheet whose font-size is below the floor; comments do not count. */
function belowFloor(css: string): number[] {
  // Blank the comments but keep their line breaks, so line numbers stay true.
  const code = css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
  const lines: number[] = []
  code.split('\n').forEach((line, index) => {
    for (const match of line.matchAll(/font-size:\s*([0-9.]+)(px|rem)\b/g)) {
      const px = Number(match[1]) * (match[2] === 'rem' ? 16 : 1)
      if (px < FLOOR_PX) lines.push(index + 1)
    }
  })
  return lines
}

describe('font-size floor (WCAG 2.2 delta, part 1)', () => {
  it('catches px and rem sizes below 11 px and ignores comments and sizes at the floor', () => {
    const css = [
      '.a { font-size: 10px; }',
      '/* font-size: 9px; */',
      '.b { font-size: 11px; }',
      '.c { font-size: 0.6rem; }',
      '.d { font-size: 0.72rem; }',
      '.e { font-size:10.9px }',
    ].join('\n')
    expect(belowFloor(css)).toEqual([1, 4, 6])
  })

  it('finds the stylesheets', () => {
    const sheets = readdirSync('src', { recursive: true }).filter((entry) => entry.endsWith('.css'))
    expect(sheets).toContain('styles.css')
  })

  it('no stylesheet under src sets a font size below 11 px', () => {
    // vitest runs from frontend/, so 'src' is the source root.
    const offenders = readdirSync('src', { recursive: true })
      .map((entry) => entry.replaceAll('\\', '/'))
      .filter((path) => path.endsWith('.css'))
      .sort()
      .flatMap((path) =>
        belowFloor(readFileSync(`src/${path}`, 'utf8')).map((line) => `${path}:${String(line)}`),
      )
    expect(offenders).toEqual([])
  })
})
