// The tutorials the Help dialog links (#933). tutorials.test.ts fails when docs/tutorials has a
// file without a line here.
export interface Tutorial {
  title: string
  /** File name in docs/tutorials. */
  file: string
  href: string
}

export const TUTORIALS: readonly Tutorial[] = []
