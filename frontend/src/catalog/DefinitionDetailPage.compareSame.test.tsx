// @vitest-environment jsdom
// #996: comparing two versions without a difference says so, and says what was compared — the
// diff reads elements, not the settings inside them.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { DefinitionDetailPage } from './DefinitionDetailPage'

const BASE = '/api/definitions/{engineId}/{definitionId}'
const DEF = 'alpha:2:abc'
let diff: Record<string, unknown>
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  const get = (path: string) => {
    const responses: Record<string, unknown> = {
      [BASE]: {
        engineId: 'engine-a',
        definitionId: DEF,
        key: 'alpha',
        version: 2,
        kind: 'BPMN',
        versions: [
          { definitionId: DEF, version: 2, latest: true },
          { definitionId: 'alpha:1:old', version: 1, latest: false },
        ],
      },
      [`${BASE}/xml`]: { xml: '<definitions/>' },
      [`${BASE}/diff`]: diff,
    }
    return Promise.resolve({ data: responses[path] ?? {}, response: { status: 200 } })
  }
  return { ...actual, api: { GET: get } }
})
vi.mock('../inspect/DiagramCanvas', () => ({ DiagramCanvas: () => <div>diagram stub</div> }))
vi.mock('./heat/HeatTab', () => ({ HeatTab: () => <div>heat stub</div> }))

afterEach(cleanup)

async function compareWithV1() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter
        initialEntries={[`/definitions/engine-a/${encodeURIComponent(DEF)}?tab=compare`]}
      >
        <Routes>
          <Route path="/definitions/:engineId/:definitionId" element={<DefinitionDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  fireEvent.change(await screen.findByLabelText('Compare with version'), {
    target: { value: 'alpha:1:old' },
  })
  await screen.findByText('diagram stub')
}

it('says that no difference was found, and what was and was not compared', async () => {
  diff = { added: [], removed: [], changed: [] }
  await compareWithV1()

  const status = screen.getByRole('status').textContent
  expect(status).toContain('No difference found between v2 and v1')
  expect(status).toContain('type and name')
  expect(status).toContain('Not compared')
  expect(status).toContain('xml tab')
})

it('does not say it when there is a difference', async () => {
  diff = { added: [], removed: [], changed: [{ id: 'approve', type: 'userTask', detail: 'name' }] }
  await compareWithV1()

  expect(screen.getByRole('heading', { name: 'Changed' })).toBeTruthy()
  expect(screen.queryByText(/No difference found/)).toBeNull()
})
