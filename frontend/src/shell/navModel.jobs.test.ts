// P-32c (#904): the Jobs page has a door. It sits in Operate, after the task browser, and
// is open to every signed-in role.
import { describe, expect, it } from 'vitest'
import type { MeDto } from '../api/me'
import { navEntries } from './navModel'

const VIEWER = { role: 'VIEWER', engineRoles: { eng1: 'VIEWER' } } as unknown as MeDto

describe('navEntries: Jobs (#904)', () => {
  it('a VIEWER gets an enabled Jobs entry in Operate', () => {
    expect(navEntries(VIEWER)).toContainEqual({ group: 'Operate', label: 'Jobs', to: '/jobs' })
  })

  it('Jobs follows the task browser', () => {
    const operate = navEntries(VIEWER)
      .filter((entry) => entry.group === 'Operate')
      .map((entry) => entry.label)
    expect(operate).toEqual(['Ops log', 'Find tasks', 'Task browser', 'Jobs', 'Incidents'])
  })
})
