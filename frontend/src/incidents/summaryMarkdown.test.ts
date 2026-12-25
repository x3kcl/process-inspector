import { describe, expect, it } from 'vitest'
import type { ErrorGroup, IncidentSummary } from '../api/model'
import { groupSummaryMarkdown, incidentSummaryMarkdown } from './summaryMarkdown'

const RAW = 'Order 4711 not found for customer jane@example.org'

const incident: IncidentSummary = {
  id: 42,
  exceptionClass: 'java.lang.IllegalStateException',
  normalizedMessage: 'Order <n> not found',
  sampleRawMessage: RAW,
  state: 'REGRESSED',
  lastTotal: 12,
  countsByEngine: {
    'engine-b': { 'order:v2': 4, 'order:v3': 1 },
    'engine-a': { 'order:v3': 7 },
  },
  firstSeen: '2026-12-01T08:15:00Z',
  lastSeen: '2026-12-24T23:59:59.123Z',
  signatureHash: 'abc123',
}

const group: ErrorGroup = {
  exceptionClass: 'org.flowable.common.engine.api.FlowableException',
  normalizedMessage: 'Unknown property used in expression: ${<id>}',
  sampleRawMessage: RAW,
  total: 312,
  deadLetterCount: 300,
  retryingCount: 12,
  countsByEngine: { 'engine-b': { 'pay:v1': 12 }, 'engine-a': { 'pay:v1': 300 } },
  signatureHash: 'def456',
}

describe('incidentSummaryMarkdown', () => {
  it('renders heading, message, state, total, engines by id, wire timestamps, hash and link', () => {
    expect(incidentSummaryMarkdown(incident, 'https://pi.example/incidents/42')).toEqual(
      [
        '## Incident: java.lang.IllegalStateException',
        '',
        'Order <n> not found',
        '',
        '- State: REGRESSED',
        '- Total: 12',
        '- Engines: engine-a 7, engine-b 5',
        '- First seen: 2026-12-01T08:15:00Z',
        '- Last seen: 2026-12-24T23:59:59.123Z',
        '- Signature: abc123',
        '- Link: https://pi.example/incidents/42',
      ].join('\n'),
    )
  })

  it('never contains the raw sample message', () => {
    const markdown = incidentSummaryMarkdown(incident, 'https://pi.example/incidents/42')
    expect(markdown.includes('4711')).toEqual(false)
    expect(markdown.includes('jane@example.org')).toEqual(false)
  })

  it('is byte-identical for the same input whatever the key order of the counts', () => {
    const reordered: IncidentSummary = {
      ...incident,
      countsByEngine: {
        'engine-a': { 'order:v3': 7 },
        'engine-b': { 'order:v3': 1, 'order:v2': 4 },
      },
    }
    expect(incidentSummaryMarkdown(reordered, 'l')).toEqual(incidentSummaryMarkdown(incident, 'l'))
  })

  it('marks a truncated total as a lower bound', () => {
    const markdown = incidentSummaryMarkdown({ ...incident, lastTruncated: true }, 'l')
    expect(markdown.split('\n')[5]).toEqual('- Total: ≥ 12')
  })

  it('leaves out what is missing: no class, no counts, no dates, no hash', () => {
    expect(
      incidentSummaryMarkdown({ countsByEngine: {} }, 'https://pi.example/incidents/7'),
    ).toEqual(
      [
        '## Incident',
        '',
        '(no message)',
        '',
        '- State: unknown',
        '- Total: 0',
        '- Link: https://pi.example/incidents/7',
      ].join('\n'),
    )
  })

  it('escapes pipe, backtick and backslash and folds line breaks in the message', () => {
    const markdown = incidentSummaryMarkdown(
      { normalizedMessage: 'a | b `c` d\\e\r\nsecond  line', exceptionClass: 'x.A|B' },
      'l',
    )
    expect(markdown.split('\n').slice(0, 3)).toEqual([
      '## Incident: x.A\\|B',
      '',
      'a \\| b \\`c\\` d\\\\e second  line',
    ])
  })
})

describe('groupSummaryMarkdown', () => {
  it('renders heading, message, total with lanes, engines by id, hash and link', () => {
    expect(groupSummaryMarkdown(group, 'https://pi.example/search?sig=def456')).toEqual(
      [
        '## Error group: org.flowable.common.engine.api.FlowableException',
        '',
        'Unknown property used in expression: ${<id>}',
        '',
        '- Total: 312 (dead-letter 300, retrying 12)',
        '- Engines: engine-a 300, engine-b 12',
        '- Signature: def456',
        '- Link: https://pi.example/search?sig=def456',
      ].join('\n'),
    )
  })

  it('never contains the raw sample message', () => {
    expect(groupSummaryMarkdown(group, 'l').includes('4711')).toEqual(false)
  })

  it('marks lower-bound counts', () => {
    expect(groupSummaryMarkdown(group, 'l', true).split('\n')[4]).toEqual(
      '- Total: ≥ 312 (dead-letter 300, retrying 12)',
    )
  })

  it('leaves out what is missing', () => {
    expect(groupSummaryMarkdown({}, 'l')).toEqual(
      ['## Error group', '', '(no message)', '', '- Total: 0', '- Link: l'].join('\n'),
    )
  })
})
