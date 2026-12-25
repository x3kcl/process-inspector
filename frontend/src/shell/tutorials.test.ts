// #933 (P-41a): the Help dialog links every tutorial in docs/tutorials. This guard reads the
// directory, so a ninth tutorial file without a line in tutorials.ts fails here.
import { readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { TUTORIALS } from './tutorials'

const BASE = 'https://github.com/x3kcl/process-inspector/blob/main/docs/tutorials/'
const FILES = readdirSync('../docs/tutorials', { recursive: true })
  .filter((name) => name.endsWith('.md'))
  .sort()

describe('TUTORIALS (#933)', () => {
  it('the directory scan sees the tutorials', () => {
    expect(FILES.length).toBeGreaterThanOrEqual(8)
  })

  it('has one entry per file in docs/tutorials, in file order', () => {
    expect(TUTORIALS.map((t) => t.file)).toEqual(FILES)
  })

  it('links each tutorial in the public repository', () => {
    expect(TUTORIALS.map((t) => t.href)).toEqual(FILES.map((file) => BASE + file))
  })

  it('gives each tutorial its own non-empty title', () => {
    const titles = TUTORIALS.map((t) => t.title.trim())
    expect(titles.filter((title) => title.length > 0)).toHaveLength(FILES.length)
    expect(new Set(titles).size).toBe(FILES.length)
  })
})
