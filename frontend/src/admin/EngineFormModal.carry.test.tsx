// @vitest-environment jsdom
// #987: a registry write replaces the whole entry, so the edit form must send back EVERY stored
// field, also the ones it does not show. STORED is `Required<…>` over the generated write request:
// a field added to the request later fails the type check here until it is part of this test.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EngineWriteRequest } from './adminEngines'
import { EngineFormModal } from './EngineFormModal'

const STORED: Required<Omit<EngineWriteRequest, 'reason'>> = {
  id: 'orders',
  name: 'Orders',
  baseUrl: 'https://orders.example/flowable-rest/service',
  environment: 'PROD',
  accentColor: '#aa3311',
  tenantId: 'tenant-eu',
  telemetryUrlTemplate: 'https://logs.example/?q={instanceId}',
  traceUrlTemplate: 'https://traces.example/?q={instanceId}',
  authType: 'oauth2-client-credentials',
  authUsername: 'orders-svc',
  passwordRef: 'ENGINE_ORDERS_PASSWORD',
  tokenRef: 'ENGINE_ORDERS_TOKEN',
  oauthTokenUrl: 'https://idp.example/oauth/token',
  oauthClientId: 'inspector',
  oauthClientSecretRef: 'ENGINE_OAUTH_SECRET',
  oauthScope: 'flowable.read',
  oauthAudience: 'orders-api',
  headerName: 'X-Api-Key',
  headerSecretRef: 'ENGINE_API_KEY',
  connectMs: 1001,
  readMs: 1002,
  writeMs: 1003,
  maxPageSize: 104,
  dlqScanCap: 105,
  alarmOldestWarnMin: 16,
  alarmOldestCritMin: 17,
  alarmOverdueGraceS: 18,
}

const REASON = 'saving the engine form'

afterEach(cleanup)

function open(existing = STORED) {
  const onSubmit = vi.fn<(body: EngineWriteRequest) => void>()
  render(
    <EngineFormModal
      existing={{ ...existing, environment: existing.environment.toLowerCase() }}
      submitting={false}
      error={undefined}
      onSubmit={onSubmit}
      onClose={vi.fn()}
    />,
  )
  return onSubmit
}

const type = (name: RegExp, value: string) => {
  fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } })
}
const save = () => {
  type(/^Reason/, REASON)
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
}

describe('EngineFormModal — an edit keeps every stored field (#987)', () => {
  it.each(['none', 'basic', 'bearer', 'oauth2-client-credentials', 'custom-header'])(
    'saving an unchanged form sends every field as stored (auth %s)',
    (authType) => {
      const onSubmit = open({ ...STORED, authType })
      save()
      expect(onSubmit.mock.calls[0]?.[0]).toEqual({ ...STORED, authType, reason: REASON })
    },
  )

  it('an emptied field is cleared and nothing else changes', () => {
    const onSubmit = open()
    type(/^Scope/, '  ')
    type(/^Log link template/, '')
    save()
    expect(onSubmit.mock.calls[0]?.[0]).toEqual({
      ...STORED,
      oauthScope: undefined,
      telemetryUrlTemplate: undefined,
      reason: REASON,
    })
  })

  it('a changed auth type drops the credentials of the old one, not the tenant or the caps', () => {
    const onSubmit = open()
    fireEvent.change(screen.getByRole('combobox', { name: /^Auth/ }), { target: { value: 'none' } })
    save()
    expect(onSubmit.mock.calls[0]?.[0]).toEqual({
      ...STORED,
      authType: 'none',
      authUsername: undefined,
      passwordRef: undefined,
      tokenRef: undefined,
      oauthTokenUrl: undefined,
      oauthClientId: undefined,
      oauthClientSecretRef: undefined,
      oauthScope: undefined,
      oauthAudience: undefined,
      headerName: undefined,
      headerSecretRef: undefined,
      reason: REASON,
    })
  })
})
