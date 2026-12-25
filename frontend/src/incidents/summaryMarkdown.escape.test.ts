// P-72 follow-up: the backend normalizer (ErrorSignatureNormalizer) replaces every quoted
// string, number, UUID and hex run with '#', so a normalized message often STARTS with '# '.
// Unescaped, the pasted summary renders that line as a level-1 heading; '_' and '*' pairs
// render as emphasis. The summary's only output is Markdown, so these must be escaped.
import { describe, expect, it } from 'vitest'
import { groupSummaryMarkdown, incidentSummaryMarkdown } from './summaryMarkdown'

describe('summary Markdown escapes heading and emphasis characters', () => {
  it('escapes the normalizer placeholder, underscores and asterisks in an incident message', () => {
    const line = incidentSummaryMarkdown(
      { normalizedMessage: '# NOT_FOUND for *all* #' },
      'l',
    ).split('\n')[2]
    expect(line).toEqual('\\# NOT\\_FOUND for \\*all\\* \\#')
  })

  it('escapes the same characters in an error-group message', () => {
    const line = groupSummaryMarkdown(
      { normalizedMessage: '# is null after MAX_RETRIES' },
      'l',
    ).split('\n')[2]
    expect(line).toEqual('\\# is null after MAX\\_RETRIES')
  })
})
