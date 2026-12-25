// P-45a (#958): no requirement id and no issue number in a string the UI can show. Operators
// read 'Protected — an ADMIN must act on it', not 'R-SAFE-05'. A source scan in the node
// environment: every non-test .ts/.tsx under src is parsed with the TypeScript compiler, so
// comments never count; only JSX text, string literals and template text do.
import { readdirSync, readFileSync } from 'node:fs'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

/** A requirement id (R-SAFE-05), 'issue #102', or a parenthesised issue reference '(#102'. */
const INTERNAL_ID = /\bR-[A-Z]{2,5}-\d+\b|\bissue #\d+|\(#\d+\b/

/** 'file:line text' for every UI string of one source file that carries an internal id. */
function internalIds(path: string, source: string): string[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const found: string[] = []
  const check = (node: ts.Node, text: string): void => {
    if (!INTERNAL_ID.test(text)) return
    const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1
    found.push(`${path}:${String(line)} ${text.replace(/\s+/g, ' ').trim()}`)
  }
  const visit = (node: ts.Node): void => {
    // Module specifiers are paths, not copy.
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return
    if (ts.isJsxText(node)) check(node, node.text)
    else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      check(node, node.text)
    } else if (ts.isTemplateExpression(node)) {
      check(node.head, node.head.text)
      for (const span of node.templateSpans) check(span.literal, span.literal.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found
}

describe('UI copy guard: no internal ids in rendered strings', () => {
  it('catches an id in a string, JSX text or a template, and ignores comments and imports', () => {
    const source = [
      "import x from './R-SAFE-05'",
      '// R-SAFE-05: a comment may name the requirement',
      "const a = 'x (R-SAFE-05)'",
      'const b = `see issue #102 for ${a}, rule R-GOV-7`',
      'const c = <p>Fixed (#12)</p>',
      '{/* R-UXQ-02 in a JSX comment */}',
      "const d = 'row #3 of R-rated 5'",
    ].join('\n')
    expect(internalIds('planted.tsx', source)).toEqual([
      'planted.tsx:3 x (R-SAFE-05)',
      'planted.tsx:4 see issue #102 for',
      'planted.tsx:4 , rule R-GOV-7',
      'planted.tsx:5 Fixed (#12)',
    ])
  })

  it('no source file under src shows a requirement id or an issue number', () => {
    // vitest runs from frontend/, so 'src' is the source root.
    const offenders = readdirSync('src', { recursive: true })
      .map((entry) => entry.replaceAll('\\', '/'))
      .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path))
      .filter((path) => !path.endsWith('.d.ts'))
      // Its strings are notes for the route smoke, never rendered.
      .filter((path) => path !== 'routing/routeTable.ts')
      .sort()
      .flatMap((path) => internalIds(path, readFileSync(`src/${path}`, 'utf8')))
    expect(offenders).toEqual([])
  })
})
