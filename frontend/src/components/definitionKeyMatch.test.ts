// #871 (P-40): what a typed definition-key fragment may mean, decided on the client against the
// catalog. The engine filter stays exact (`key=`), so an exact key is never widened; anything
// else is a case-insensitive "contains" on key or name. Only BPMN definitions count: the search
// filter is a process-definition key.
import { describe, expect, it } from 'vitest'
import { matchDefinitionKeys } from './definitionKeyMatch'

const CATALOG = [
  { key: 'acmeOrderOrchestrator', name: 'Acme order orchestrator', kind: 'BPMN' },
  { key: 'order', name: 'Order', kind: 'BPMN' },
  { key: 'orderRefund', name: 'Refund', kind: 'BPMN' },
  { key: 'payment', name: 'Card payment', kind: 'BPMN' },
  { key: 'shipping', name: 'Ship the ORDER', kind: 'BPMN' },
]

describe('matchDefinitionKeys (#871)', () => {
  it('an exact key wins over every partial match', () => {
    expect(matchDefinitionKeys('order', CATALOG)).toEqual([{ key: 'order', name: 'Order' }])
  })

  it('exact is case-sensitive, like the engine filter: another case is only a partial match', () => {
    expect(matchDefinitionKeys('Order', CATALOG).map((o) => o.key)).toEqual([
      'acmeOrderOrchestrator',
      'order',
      'orderRefund',
      'shipping',
    ])
  })

  it('a fragment matches case-insensitively inside the key', () => {
    expect(matchDefinitionKeys('ORCH', CATALOG)).toEqual([
      { key: 'acmeOrderOrchestrator', name: 'Acme order orchestrator' },
    ])
  })

  it('a fragment matches case-insensitively inside the name', () => {
    expect(matchDefinitionKeys('card', CATALOG)).toEqual([{ key: 'payment', name: 'Card payment' }])
  })

  it('keeps the catalog order and trims the input', () => {
    expect(matchDefinitionKeys('  refund ', CATALOG).map((o) => o.key)).toEqual(['orderRefund'])
    expect(matchDefinitionKeys('p', CATALOG).map((o) => o.key)).toEqual(['payment', 'shipping'])
  })

  it('the same key on two engines is one option', () => {
    const twice = [
      { key: 'payment', name: 'Card payment', kind: 'BPMN' },
      { key: 'payment', name: 'Card payment', kind: 'BPMN' },
    ]
    expect(matchDefinitionKeys('pay', twice)).toEqual([{ key: 'payment', name: 'Card payment' }])
  })

  it('no match, a blank input and an empty catalog give no option', () => {
    expect(matchDefinitionKeys('invoice', CATALOG)).toEqual([])
    expect(matchDefinitionKeys('', CATALOG)).toEqual([])
    expect(matchDefinitionKeys('   ', CATALOG)).toEqual([])
    expect(matchDefinitionKeys('order', [])).toEqual([])
  })

  it('skips case definitions and rows without a key', () => {
    const mixed = [
      { key: 'orderCase', name: 'Order case', kind: 'CMMN' },
      { name: 'Order without key', kind: 'BPMN' },
      { key: 'orderFlow', kind: 'BPMN' },
    ]
    expect(matchDefinitionKeys('order', mixed)).toEqual([{ key: 'orderFlow' }])
    // An exact key of a case definition is no process-definition key either.
    expect(matchDefinitionKeys('orderCase', mixed)).toEqual([])
  })
})
