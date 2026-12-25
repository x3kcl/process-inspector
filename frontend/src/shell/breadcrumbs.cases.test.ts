// #930: a case page leads back to the Cases page (#905). The trail is Cases › engine › case.
import { expect, it } from 'vitest'
import { caseCrumbs } from './breadcrumbs'

it('case trail starts on the Cases page, then the engine search, then the case itself', () => {
  expect(caseCrumbs({ engineId: 'eng1', engineName: 'Payments', caseLabel: 'dispute' })).toEqual([
    { label: 'Cases', to: '/cases' },
    { label: 'Payments', to: '/search?engines=eng1' },
    { label: 'dispute' },
  ])
})

it('case trail falls back to the engine id while the engine name is unknown', () => {
  expect(caseCrumbs({ engineId: 'eng1', caseLabel: 'case-1' })).toEqual([
    { label: 'Cases', to: '/cases' },
    { label: 'eng1', to: '/search?engines=eng1' },
    { label: 'case-1' },
  ])
})
