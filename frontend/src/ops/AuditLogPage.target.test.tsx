// @vitest-environment jsdom
// #995: the Target of a configuration action is what it changed, never the raw `_inspector`.
import { QueryClientProvider, QueryClient } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AuditEntryDto } from '../api/model'
import { AuditLogPage } from './AuditLogPage'
import { buildShiftReport } from './shiftReport'

function configRow(id: string, action: string, target: Record<string, unknown>): AuditEntryDto {
  const wire: Record<string, unknown> = {
    id,
    actor: 'k.meier',
    action,
    engineId: '_inspector',
    instanceId: null,
    ts: '2026-12-26T05:00:00Z',
    outcome: 'ok',
    target,
  }
  return wire
}

const rows = [
  configRow('1', 'instance-protect', {
    label: 'engine-a:pi-7',
    engineId: 'engine-a',
    instanceId: 'pi-7',
  }),
  configRow('2', 'config-scope-mapping-reload', {
    label: 'Inspector settings',
    engineId: null,
    instanceId: null,
  }),
]

const getMock = vi.fn().mockResolvedValue({ data: rows, response: { status: 200 } })
vi.mock('../api/client', () => ({
  api: { GET: (...args: unknown[]) => getMock(...args) as unknown },
  ApiError: class extends Error {},
}))
vi.mock('../api/me', () => ({ useMe: () => ({ data: { username: 'k.meier' } }) }))
vi.mock('../api/meta', () => ({ useTicketUrlTemplate: () => undefined }))
// jsdom has no layout, so AG Grid draws no cells there: render the Target column of every row.
vi.mock('ag-grid-react', () => ({
  AgGridReact: (props: {
    rowData: AuditEntryDto[]
    columnDefs: { colId?: string; cellRenderer: (p: { data: AuditEntryDto }) => ReactNode }[]
  }) => (
    <ul>
      {props.rowData.map((data) => (
        <li key={data.id}>
          {props.columnDefs.find((c) => c.colId === 'target')?.cellRenderer({ data })}
        </li>
      ))}
    </ul>
  ),
}))

afterEach(cleanup)

describe('operations log target of a configuration action (#995)', () => {
  it('links the protected case and names the rest in words', async () => {
    render(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient()}>
          <AuditLogPage />
        </QueryClientProvider>
      </MemoryRouter>,
    )
    expect(await screen.findAllByRole('listitem')).toHaveLength(2)

    const link = screen.getByRole('link', { name: 'engine-a:pi-7' })
    expect(link.getAttribute('href')).toBe('/inspect/engine-a/pi-7?tab=audit')
    expect(screen.getByText('Inspector settings').closest('a')).toBeNull()
    expect(screen.queryByText(/_inspector/)).toBeNull()
  })

  it('puts the same words in the copied shift report', () => {
    const report = buildShiftReport(rows, { actor: 'k.meier', sinceIso: '', nowMs: 0 })

    expect(report).toContain('instance-protect  engine-a:pi-7')
    expect(report).toContain('config-scope-mapping-reload  Inspector settings')
    expect(report).not.toContain('_inspector')
  })
})
