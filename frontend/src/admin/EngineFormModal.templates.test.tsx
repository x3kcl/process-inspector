// @vitest-environment jsdom
// #976: both link templates are editable in the engine form. A PUT replaces the whole entry, so
// the form must also send back a template it was opened with — saving a rename never drops it.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AdminEngineDto, EngineWriteRequest } from './adminEngines'
import { EngineFormModal } from './EngineFormModal'

const LOGS = 'https://logs.example/?q={instanceId}'
const TRACES = 'https://traces.example/?q={instanceId}&from={from}&to={to}'

const EXISTING: AdminEngineDto = {
  id: 'orders',
  name: 'Orders',
  baseUrl: 'https://orders.example/flowable-rest/service',
  environment: 'prod',
  authType: 'none',
  telemetryUrlTemplate: LOGS,
  traceUrlTemplate: TRACES,
}

afterEach(cleanup)

function open(existing?: AdminEngineDto) {
  const onSubmit = vi.fn<(body: EngineWriteRequest) => void>()
  render(
    <EngineFormModal
      existing={existing}
      submitting={false}
      error={undefined}
      onSubmit={onSubmit}
      onClose={vi.fn()}
    />,
  )
  return onSubmit
}

const field = (name: RegExp) => screen.queryByRole<HTMLInputElement>('textbox', { name })
const type = (name: RegExp, value: string) => {
  const input = field(name)
  expect(input).not.toBeNull()
  if (input !== null) fireEvent.change(input, { target: { value } })
}

describe('EngineFormModal — log and trace link templates (#976)', () => {
  it('shows both stored templates and keeps them when something else is edited', () => {
    const onSubmit = open(EXISTING)
    expect(field(/^Log link template/)?.value).toBe(LOGS)
    expect(field(/^Trace link template/)?.value).toBe(TRACES)

    type(/^Name/, 'Orders EU')
    type(/^Reason/, 'renaming the orders engine')
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Orders EU',
        telemetryUrlTemplate: LOGS,
        traceUrlTemplate: TRACES,
      }),
    )
  })

  it('sends a new template trimmed and clears one that was emptied', () => {
    const onSubmit = open(EXISTING)
    type(/^Log link template/, '  ')
    type(/^Trace link template/, ' https://tempo.example/?q={instanceId} ')
    type(/^Reason/, 'moving to a new trace store')
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        telemetryUrlTemplate: undefined,
        traceUrlTemplate: 'https://tempo.example/?q={instanceId}',
      }),
    )
  })

  it('names the placeholders next to the fields', () => {
    open()
    expect(field(/^Trace link template/)?.value).toBe('')
    for (const token of ['{instanceId}', '{businessKey}', '{failureTime}', '{from}', '{to}']) {
      expect(screen.getByText(token, { selector: 'code' })).toBeDefined()
    }
  })
})
