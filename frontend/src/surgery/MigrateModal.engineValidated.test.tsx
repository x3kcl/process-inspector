// @vitest-environment jsdom
// The engine-validated pre-check (#968, INSTANCE-MIGRATION.md §2.1): on Flowable 8.0+ the BFF
// also asks the engine's own validator. The modal then shows the engine's messages next to
// the Inspector's static findings, labelled advisory. On older engines nothing changes.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InstanceDetail } from '../api/model'
import type { DefinitionVersionsResponse, MigrationPreview } from '../api/migrate'

vi.mock('../api/me', () => ({
  useMe: () => ({ data: {} }),
  roleOn: vi.fn(),
}))

const previewMutate = vi.fn()

vi.mock('../api/migrate', async () => {
  const actual = await vi.importActual<typeof import('../api/migrate')>('../api/migrate')
  return {
    ...actual,
    useDefinitionVersions: () => ({
      data: VERSIONS,
      isPending: false,
      isError: false,
      isSuccess: true,
    }),
    useMigratePreview: () => ({
      mutate: previewMutate,
      reset: vi.fn(),
      isPending: false,
      error: null,
    }),
    useMigrateExecute: () => ({
      mutate: vi.fn(),
      reset: vi.fn(),
      isPending: false,
      error: undefined,
    }),
  }
})

import { MigrateModal } from './MigrateModal'

afterEach(() => {
  cleanup()
  previewMutate.mockClear()
})

const VITALS: InstanceDetail = {
  compositeId: 'engine-80:pi-1',
  engineId: 'engine-80',
  processInstanceId: 'pi-1',
  businessKey: 'ORD-77',
  processDefinitionId: 'demoMigration:1:def-1',
  definitionKey: 'demoMigration',
  definitionVersion: 1,
  status: 'ACTIVE',
  flags: { ended: false, suspended: false },
}

const VERSIONS: DefinitionVersionsResponse = {
  engineId: 'engine-80',
  key: 'demoMigration',
  latestVersion: 2,
  totalVersions: 2,
  complete: true,
  versions: [
    { definitionId: 'demoMigration:1:def-1', version: 1, latest: false, runningInstanceCount: 1 },
    { definitionId: 'demoMigration:2:def-2', version: 2, latest: true, runningInstanceCount: 0 },
  ],
}

const OLD_BANNER = 'Inspector pre-check — this is not a Flowable validation.'
const VALIDATED_BANNER =
  "Inspector pre-check, plus Flowable's own migration validator. Both are advice."
// The sentence flowable-rest 8.0.0 really answers (backend wire/8.0/validate-migration-rejected.json).
const ENGINE_MESSAGE =
  "Process instance (id:'pi-1') has a running Activity (id:'reviewTask') that is not mapped for migration (Or its Multi-Instance parent)"

const PREVIEW: MigrationPreview = {
  engineId: 'engine-80',
  instanceId: 'pi-1',
  fromDefinitionId: 'demoMigration:1:def-1',
  fromDefinitionKey: 'demoMigration',
  fromVersion: 1,
  toProcessDefinitionId: 'demoMigration:2:def-2',
  toVersion: 2,
  engineValidated: false,
  executable: true,
  activities: [],
  targetActivities: [],
  activityStateDigest: 'digest-1',
  callActivityChildCount: 0,
  method: 'POST',
  enginePath: '/runtime/process-instances/pi-1/migrate',
  restBody: {},
  summary: 'All 1 active activit(ies) map.',
  banner: OLD_BANNER,
}

async function reachPreCheck(preview: MigrationPreview) {
  previewMutate.mockImplementation(
    (_body: unknown, opts?: { onSuccess?: (r: MigrationPreview) => void }) => {
      opts?.onSuccess?.(preview)
    },
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <MigrateModal
          engineId="engine-80"
          instanceId="pi-1"
          vitals={VITALS}
          engine={{ id: 'engine-80', environment: 'dev', mode: 'read-write' }}
          onClose={vi.fn()}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await waitFor(() => {
    expect(screen.getByRole('button', { name: /Check mapping/ })).toHaveProperty('disabled', false)
  })
  fireEvent.click(screen.getByRole('button', { name: /Check mapping/ }))
  await waitFor(() => {
    expect(screen.getByText(preview.summary ?? '')).toBeTruthy()
  })
}

describe('MigrateModal — engine-validated pre-check (#968)', () => {
  it('lists the engine’s messages verbatim, counted and labelled advisory', async () => {
    await reachPreCheck({
      ...PREVIEW,
      engineValidated: true,
      engineMessages: [ENGINE_MESSAGE, 'a second engine sentence'],
      banner: VALIDATED_BANNER,
    })

    expect(screen.getByText(VALIDATED_BANNER)).toBeTruthy()
    const result = screen.getByRole('group', { name: 'Flowable validator result' })
    expect(within(result).getByText('Flowable’s validator reported 2 messages')).toBeTruthy()
    const items = within(result).getAllByRole('listitem')
    expect(items.map((li) => li.textContent)).toEqual([ENGINE_MESSAGE, 'a second engine sentence'])
    expect(within(result).getByText(/Advisory/)).toBeTruthy()
  })

  it('says "1 message" for a single one', async () => {
    await reachPreCheck({
      ...PREVIEW,
      engineValidated: true,
      engineMessages: [ENGINE_MESSAGE],
      banner: VALIDATED_BANNER,
    })

    const result = screen.getByRole('group', { name: 'Flowable validator result' })
    expect(within(result).getByText('Flowable’s validator reported 1 message')).toBeTruthy()
  })

  it('an empty list reads "no problems", and still says the engine can reject at execute', async () => {
    await reachPreCheck({
      ...PREVIEW,
      engineValidated: true,
      engineMessages: [],
      banner: VALIDATED_BANNER,
    })

    const result = screen.getByRole('group', { name: 'Flowable validator result' })
    expect(within(result).getByText('Flowable’s validator reported no problems')).toBeTruthy()
    expect(within(result).queryAllByRole('listitem')).toHaveLength(0)
    expect(
      within(result).getByText(/can still reject this migration when you execute/),
    ).toBeTruthy()
  })

  it('without engine validation the old banner stays and no validator result is shown', async () => {
    await reachPreCheck(PREVIEW)

    expect(screen.getByText(OLD_BANNER)).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Flowable validator result' })).toBeNull()
    expect(screen.queryByText(/Flowable’s validator reported/)).toBeNull()
  })

  it('messages without the engineValidated marker are not shown as an engine verdict', async () => {
    await reachPreCheck({ ...PREVIEW, engineValidated: false, engineMessages: [ENGINE_MESSAGE] })

    expect(screen.queryByRole('group', { name: 'Flowable validator result' })).toBeNull()
    expect(screen.queryByText(ENGINE_MESSAGE)).toBeNull()
  })
})
