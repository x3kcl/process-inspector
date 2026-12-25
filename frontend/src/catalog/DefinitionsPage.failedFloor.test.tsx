// @vitest-environment jsdom
// P-34b (#913): engines without the scopeType capability (before 6.8) always send
// deadletterTruncated=false, so the unified dlqScan marker is the only sign of a capped
// dead-letter scan there. The Failed count must be a labelled lower bound in that case too.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DefinitionsPage } from './DefinitionsPage'

const get = vi.fn<(path: string) => Promise<unknown>>()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return { ...actual, api: { GET: (path: string) => get(path) } }
})

afterEach(() => {
  cleanup()
  get.mockReset()
})

function definition(engineId: string, key: string) {
  return {
    engineId,
    kind: 'BPMN',
    definitionId: `${key}:2:${engineId}`,
    key,
    name: `${key} process`,
    version: 2,
    latest: true,
    suspended: false,
    runningCount: 1,
    countLowerBound: false,
    protectedDefinition: false,
  }
}

async function failedCell(key: string, dlqScan: string): Promise<string | null | undefined> {
  const triage = {
    perEngine: {
      'engine-a': { ok: true, dlqScan, deadletterTruncated: false },
      'engine-b': { ok: true, dlqScan: 'complete', deadletterTruncated: false },
    },
    definitionFailures: {
      'engine-a': [{ key: 'alpha', version: 2, failedInstances: 2, oldestFailedJobCreated: null }],
      'engine-b': [{ key: 'alpha', version: 2, failedInstances: 4, oldestFailedJobCreated: null }],
    },
  }
  const catalog = {
    countsBounded: false,
    perEngine: {},
    definitions: [
      definition('engine-a', 'alpha'),
      definition('engine-b', 'alpha'),
      definition('engine-b', 'beta'),
    ],
  }
  get.mockImplementation((path: string) =>
    Promise.resolve({
      data: path === '/api/triage' ? triage : catalog,
      error: undefined,
      response: { status: 200 },
    }),
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/definitions']}>
        <DefinitionsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await screen.findAllByRole('link', { name: 'Instances' })
  const index = screen
    .getAllByRole('columnheader')
    .findIndex((column) => column.textContent === 'Failed')
  const body = screen.getByRole('table').querySelector('tbody') as HTMLElement
  const row = within(body)
    .getAllByRole('row')
    .find((candidate) => within(candidate).queryByText(key) !== null)
  return row === undefined ? undefined : within(row).getAllByRole('cell')[index]?.textContent
}

describe('Definitions page: a capped scan marked only by dlqScan', () => {
  it('labels the Failed count as a lower bound when dlqScan says truncated', async () => {
    expect(await failedCell('alpha', 'truncated@500')).toBe('≥ 6')
  })

  it('keeps the count of a key on an engine with a complete scan exact', async () => {
    expect(await failedCell('beta', 'truncated@500')).toBe('0')
  })

  it('keeps the count exact when every scan is complete', async () => {
    expect(await failedCell('alpha', 'complete')).toBe('6')
  })
})
