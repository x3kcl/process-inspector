// Add / edit an engine (docs/REGISTRY-CRUD.md §11). Secrets are entered as env-var REF NAMES only
// (never a value, iron rule). SSRF validation is server-side: a rejected base-URL comes back as the
// rule-named 400 and is shown inline. id is immutable — shown read-only on edit.
import { useState } from 'react'
import { ApiError } from '../api/client'
import { useProdGuard } from '../actions/guard'
import { ModalShell } from '../components/ModalShell'
import type { AdminEngineDto, EngineWriteRequest } from './adminEngines'
import { toEnvironment, type Environment } from './lifecycle'

type AuthType = 'basic' | 'bearer' | 'none' | 'oauth2-client-credentials' | 'custom-header'

const OAUTH = 'oauth2-client-credentials'

/** The write request with every key spelled out — the value may still be undefined. */
type EveryField = {
  [K in keyof Required<EngineWriteRequest>]: EngineWriteRequest[K]
}

interface Props {
  /** Present = edit; absent = add. */
  existing?: AdminEngineDto
  submitting: boolean
  error: unknown
  onSubmit: (body: EngineWriteRequest) => void
  onClose: () => void
}

export function EngineFormModal({ existing, submitting, error, onSubmit, onClose }: Props) {
  const editing = existing !== undefined
  const [id, setId] = useState(existing?.id ?? '')
  const [name, setName] = useState(existing?.name ?? '')
  const [baseUrl, setBaseUrl] = useState(existing?.baseUrl ?? '')
  const [environment, setEnvironment] = useState<Environment>(toEnvironment(existing?.environment))
  const storedAuthType = (existing?.authType as AuthType | undefined) ?? 'none'
  const [authType, setAuthType] = useState<AuthType>(storedAuthType)
  const [authUsername, setAuthUsername] = useState(existing?.authUsername ?? '')
  const [passwordRef, setPasswordRef] = useState(existing?.passwordRef ?? '')
  const [tokenRef, setTokenRef] = useState(existing?.tokenRef ?? '')
  const [oauthTokenUrl, setOauthTokenUrl] = useState(existing?.oauthTokenUrl ?? '')
  const [oauthClientId, setOauthClientId] = useState(existing?.oauthClientId ?? '')
  const [oauthClientSecretRef, setOauthClientSecretRef] = useState(
    existing?.oauthClientSecretRef ?? '',
  )
  const [oauthScope, setOauthScope] = useState(existing?.oauthScope ?? '')
  const [headerName, setHeaderName] = useState(existing?.headerName ?? '')
  const [headerSecretRef, setHeaderSecretRef] = useState(existing?.headerSecretRef ?? '')
  const [telemetryUrlTemplate, setTelemetryUrlTemplate] = useState(
    existing?.telemetryUrlTemplate ?? '',
  )
  const [traceUrlTemplate, setTraceUrlTemplate] = useState(existing?.traceUrlTemplate ?? '')
  // Admin CRUD, not verb-tiered: always required ≥10, regardless of environment.
  const guard = useProdGuard({ reasonRule: { required: true, minLength: 10 } })
  const { reason, setReason, reasonOk } = guard
  const canSubmit = id.trim() !== '' && name.trim() !== '' && baseUrl.trim() !== '' && reasonOk

  /** A credential field: what was typed for its own auth type, as stored while the type is unchanged. */
  const forAuth = (type: AuthType, typed: string, stored: string | undefined) => {
    if (authType === type) return typed.trim() || undefined
    return authType === storedAuthType ? stored : undefined
  }

  const submit = () => {
    if (!canSubmit) return
    // A write replaces the whole registry entry (#987): name EVERY field. One the form does not show
    // goes back as stored; `EveryField` makes a field added to the request later a type error here.
    const body: EveryField = {
      id: id.trim(),
      name: name.trim(),
      baseUrl: baseUrl.trim(),
      environment,
      accentColor: existing?.accentColor,
      tenantId: existing?.tenantId,
      telemetryUrlTemplate: telemetryUrlTemplate.trim() || undefined,
      traceUrlTemplate: traceUrlTemplate.trim() || undefined,
      authType,
      authUsername:
        authType === 'none'
          ? forAuth('basic', authUsername, existing?.authUsername)
          : authUsername.trim() || undefined,
      passwordRef: forAuth('basic', passwordRef, existing?.passwordRef),
      tokenRef: forAuth('bearer', tokenRef, existing?.tokenRef),
      oauthTokenUrl: forAuth(OAUTH, oauthTokenUrl, existing?.oauthTokenUrl),
      oauthClientId: forAuth(OAUTH, oauthClientId, existing?.oauthClientId),
      oauthClientSecretRef: forAuth(OAUTH, oauthClientSecretRef, existing?.oauthClientSecretRef),
      oauthScope: forAuth(OAUTH, oauthScope, existing?.oauthScope),
      oauthAudience: authType === storedAuthType ? existing?.oauthAudience : undefined,
      headerName: forAuth('custom-header', headerName, existing?.headerName),
      headerSecretRef: forAuth('custom-header', headerSecretRef, existing?.headerSecretRef),
      connectMs: existing?.connectMs,
      readMs: existing?.readMs,
      writeMs: existing?.writeMs,
      maxPageSize: existing?.maxPageSize,
      dlqScanCap: existing?.dlqScanCap,
      alarmOldestWarnMin: existing?.alarmOldestWarnMin,
      alarmOldestCritMin: existing?.alarmOldestCritMin,
      alarmOverdueGraceS: existing?.alarmOverdueGraceS,
      reason: reason.trim(),
    }
    onSubmit(body)
  }

  const message =
    error instanceof ApiError ? error.message : error != null ? 'Request failed' : null

  return (
    <ModalShell
      title={editing ? `Edit engine ${existing.id ?? ''}` : 'Add an engine'}
      environment={environment}
      onClose={onClose}
      footer={
        <div className="modal-footer">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="danger"
            disabled={!canSubmit || submitting}
            onClick={submit}
          >
            {submitting ? 'Saving…' : editing ? 'Save changes' : 'Add engine (as draft)'}
          </button>
        </div>
      }
    >
      <form
        className="engine-form"
        onSubmit={(e) => {
          e.preventDefault()
        }}
      >
        <label>
          Engine id {editing && <span className="muted">(immutable)</span>}
          <input
            value={id}
            readOnly={editing}
            placeholder="orders-prod"
            onChange={(e) => {
              setId(e.target.value)
            }}
          />
        </label>
        <label>
          Name
          <input
            value={name}
            onChange={(e) => {
              setName(e.target.value)
            }}
          />
        </label>
        <label>
          Base URL
          <input
            value={baseUrl}
            placeholder="https://orders.corp.example.com/flowable-rest/service"
            onChange={(e) => {
              setBaseUrl(e.target.value)
            }}
          />
        </label>
        <label>
          Environment
          <select
            value={environment}
            onChange={(e) => {
              setEnvironment(e.target.value as Environment)
            }}
          >
            <option value="DEV">dev</option>
            <option value="TEST">test</option>
            <option value="PROD">prod</option>
          </select>
        </label>
        <label>
          Auth
          <select
            value={authType}
            onChange={(e) => {
              setAuthType(e.target.value as AuthType)
            }}
          >
            <option value="none">none</option>
            <option value="basic">basic</option>
            <option value="bearer">bearer</option>
            <option value="oauth2-client-credentials">oauth2 client credentials</option>
            <option value="custom-header">custom header</option>
          </select>
        </label>
        {authType === 'basic' && (
          <>
            <label>
              Username
              <input
                value={authUsername}
                onChange={(e) => {
                  setAuthUsername(e.target.value)
                }}
              />
            </label>
            <label>
              Password ref <span className="muted">(env-var name, never a value)</span>
              <input
                value={passwordRef}
                placeholder="ENGINE_ORDERS_PASSWORD"
                onChange={(e) => {
                  setPasswordRef(e.target.value)
                }}
              />
            </label>
          </>
        )}
        {authType === 'bearer' && (
          <label>
            Token ref <span className="muted">(env-var name, never a value)</span>
            <input
              value={tokenRef}
              placeholder="ENGINE_ORDERS_TOKEN"
              onChange={(e) => {
                setTokenRef(e.target.value)
              }}
            />
          </label>
        )}
        {authType === 'oauth2-client-credentials' && (
          <>
            <label>
              Token URL
              <input
                value={oauthTokenUrl}
                placeholder="https://idp.example.com/oauth/token"
                onChange={(e) => {
                  setOauthTokenUrl(e.target.value)
                }}
              />
            </label>
            <label>
              Client id
              <input
                value={oauthClientId}
                onChange={(e) => {
                  setOauthClientId(e.target.value)
                }}
              />
            </label>
            <label>
              Client secret ref <span className="muted">(env-var name, never a value)</span>
              <input
                value={oauthClientSecretRef}
                placeholder="ENGINE_OAUTH_SECRET"
                onChange={(e) => {
                  setOauthClientSecretRef(e.target.value)
                }}
              />
            </label>
            <label>
              Scope <span className="muted">(optional)</span>
              <input
                value={oauthScope}
                onChange={(e) => {
                  setOauthScope(e.target.value)
                }}
              />
            </label>
          </>
        )}
        {authType === 'custom-header' && (
          <>
            <label>
              Header name
              <input
                value={headerName}
                placeholder="X-Api-Key"
                onChange={(e) => {
                  setHeaderName(e.target.value)
                }}
              />
            </label>
            <label>
              Header secret ref <span className="muted">(env-var name, never a value)</span>
              <input
                value={headerSecretRef}
                placeholder="ENGINE_API_KEY"
                onChange={(e) => {
                  setHeaderSecretRef(e.target.value)
                }}
              />
            </label>
          </>
        )}
        <label>
          Log link template <span className="muted">(optional)</span>
          <input
            value={telemetryUrlTemplate}
            aria-describedby="link-template-hint"
            placeholder="https://logs.example.com/?q={instanceId}"
            onChange={(e) => {
              setTelemetryUrlTemplate(e.target.value)
            }}
          />
        </label>
        <label>
          Trace link template <span className="muted">(optional)</span>
          <input
            value={traceUrlTemplate}
            aria-describedby="link-template-hint"
            placeholder="https://traces.example.com/?q={instanceId}&from={from}&to={to}"
            onChange={(e) => {
              setTraceUrlTemplate(e.target.value)
            }}
          />
        </label>
        <p className="strip-note" id="link-template-hint">
          Placeholders: <code>{'{instanceId}'}</code>, <code>{'{businessKey}'}</code>,{' '}
          <code>{'{failureTime}'}</code>, <code>{'{from}'}</code> and <code>{'{to}'}</code> (15
          minutes before and after the failure). An empty field shows no link.
        </p>
        <label>
          Reason <span className="muted">(≥10 chars, audited)</span>
          <input
            value={reason}
            aria-invalid={!reasonOk}
            onChange={(e) => {
              setReason(e.target.value)
            }}
          />
        </label>
        <p className="strip-note">
          The BFF will dial this URL from the server network. A new engine is added disabled +
          read-only; test the connection, then enable it.
        </p>
        {message != null && (
          <p className="error-banner" role="alert">
            {message}
          </p>
        )}
      </form>
    </ModalShell>
  )
}
