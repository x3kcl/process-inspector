// @vitest-environment jsdom
// Engine validation in the cohort analysis (#969). On Flowable 8.0+ the analysis also asks the
// engine's validator per instance; the modal shows "answered for N of M" and the grouped
// messages, labelled advisory. Below 8.0 it says validation is not available: "no messages"
// must never read as a clearance.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OpsDrawerProvider } from '../ops/drawerState'
import { CohortMigrateModal } from './CohortMigrateModal'

const post = vi.fn()
const get = vi.fn()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    api: {
      POST: (...args: unknown[]) => post(...args) as unknown,
      GET: (...args: unknown[]) => get(...args) as unknown,
    },
  }
})

afterEach(() => {
  cleanup()
  post.mockReset()
  get.mockReset()
})

const ok = (data: unknown) => Promise.resolve({ data, error: undefined, response: { status: 200 } })

// The sentence the BFF stores for flowable-rest 8.0.0's answer, instance id masked.
const UNMAPPED =
  "Process instance (id:'…') has a running Activity (id:'reviewTask') that is not mapped for migration (Or its Multi-Instance parent)"

async function analyzed(capabilities: Record<string, boolean>, analysis: Record<string, unknown>) {
  get.mockImplementation((path: string) => {
    if (path === '/api/engines')
      return ok([{ id: 'engine-a', name: 'A', environment: 'dev', capabilities }])
    return ok({
      id: 'an-1',
      status: 'COMPLETED',
      executableIds: ['i1', 'i2'],
      blockerCount: 1,
      warningCount: 0,
      instanceTotal: 3,
      lowerBound: false,
      banner: 'Inspector estimate — the engine is the only ground truth at execute',
      ...analysis,
    })
  })
  post.mockImplementation((path: string) => {
    if (path === '/api/migration/cohorts/preview')
      return ok({ count: 3, truncated: false, cap: 500 })
    return ok({ id: 'an-1', status: 'RUNNING' })
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <OpsDrawerProvider>
        <CohortMigrateModal
          engineId="engine-a"
          fromDefinitionId="demo:1:x"
          versions={[
            { definitionId: 'demo:1:x', version: 1 },
            { definitionId: 'demo:2:y', version: 2, latest: true },
          ]}
          onClose={vi.fn()}
        />
      </OpsDrawerProvider>
    </QueryClientProvider>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Preview count' }))
  await screen.findByText(/3 running instances/)
  fireEvent.click(screen.getByRole('button', { name: 'Analyze' }))
  await screen.findByText(/2 executable · 1 with a blocker/)
}

describe('CohortMigrateModal — engine validation (#969)', () => {
  it('on 8.0+ shows "answered for N of M" and each grouped message with its instance count', async () => {
    await analyzed(
      { migration: true, migrationValidation: true },
      {
        engineValidatedCount: 3,
        engineMessages: [
          { message: UNMAPPED, instances: 2 },
          { message: 'another engine sentence', instances: 1 },
        ],
      },
    )

    const block = screen.getByRole('group', { name: 'Flowable validator result' })
    expect(
      within(block).getByText('Flowable’s validator answered for 3 of 3 analyzed instances'),
    ).toBeTruthy()
    const items = within(block).getAllByRole('listitem')
    expect(items.map((li) => li.textContent)).toEqual([
      `${UNMAPPED} — 2 instances`,
      'another engine sentence — 1 instance',
    ])
    expect(within(block).getByText(/Advisory/)).toBeTruthy()
  })

  it('on 8.0+ with no message says so, and that the engine can still reject', async () => {
    await analyzed(
      { migration: true, migrationValidation: true },
      { engineValidatedCount: 3, engineMessages: [] },
    )

    const block = screen.getByRole('group', { name: 'Flowable validator result' })
    expect(
      within(block).getByText('Flowable’s validator answered for 3 of 3 analyzed instances'),
    ).toBeTruthy()
    expect(within(block).getByText(/It reported no problems for them/)).toBeTruthy()
    expect(within(block).getByText(/can still reject a migration at execute/)).toBeTruthy()
    expect(within(block).queryAllByRole('listitem')).toHaveLength(0)
  })

  it('a partial answer never reads "no problems" for the whole cohort', async () => {
    await analyzed(
      { migration: true, migrationValidation: true },
      { engineValidatedCount: 1, engineMessages: [] },
    )

    const block = screen.getByRole('group', { name: 'Flowable validator result' })
    expect(
      within(block).getByText('Flowable’s validator answered for 1 of 3 analyzed instances'),
    ).toBeTruthy()
    expect(within(block).getByText(/2 were not validated/)).toBeTruthy()
  })

  it('an 8.0+ analysis the validator answered for nobody claims nothing', async () => {
    await analyzed(
      { migration: true, migrationValidation: true },
      { engineValidatedCount: 0, engineMessages: [] },
    )

    const block = screen.getByRole('group', { name: 'Flowable validator result' })
    expect(
      within(block).getByText('Flowable’s validator answered for 0 of 3 analyzed instances'),
    ).toBeTruthy()
    expect(within(block).queryByText(/It reported no problems/)).toBeNull()
  })

  it('below 8.0 says engine validation is not available, never "no problems"', async () => {
    await analyzed({ migration: true, migrationValidation: false }, {})

    expect(screen.getByText('Engine validation is not available on this engine.')).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Flowable validator result' })).toBeNull()
    expect(screen.queryByText(/reported no problems/)).toBeNull()
  })
})
