// Minimal ambient typing for the #245 stylesheet guardrail test (DepthWallNote.test.tsx),
// which reads styles.css as text at test time. This repo deliberately has no @types/node
// (src is DOM-typed; vitest stubs CSS imports — even `?raw` — to '', so a Vite raw import
// cannot serve here). Only the one shape the test uses is declared; if @types/node is ever
// added, delete this file.
declare module 'node:fs' {
  export function readFileSync(path: URL | string, encoding: 'utf8'): string
  // rawTableGuard.test.ts (#869) walks src/ for raw <table> markup.
  export function readdirSync(path: string, options: { recursive: true }): string[]
  // routeCoverageGuard.test.ts and e2e/route-smoke.spec.ts (#921): a fixture tree, an optional file.
  export function existsSync(path: URL | string): boolean
  export function mkdtempSync(prefix: string): string
  export function mkdirSync(path: string, options: { recursive: true }): void
  export function writeFileSync(path: string, data: string): void
  export function rmSync(path: string, options: { recursive: true; force: true }): void
}
// routeCoverageGuard.test.ts (#921) runs the coverage guard script for real.
declare module 'node:child_process' {
  export function execFileSync(
    file: string,
    args: string[],
    options: { encoding: 'utf8'; stdio: 'pipe' },
  ): string
}
declare module 'node:os' {
  export function tmpdir(): string
}
