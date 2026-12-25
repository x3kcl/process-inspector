// v2 instance migration — STRICTLY pre-check-first (P0 re-lock). Step 1 picks the target
// version (the definition-versions on-ramp). Step 2 "Check mapping" renders the BFF STATIC
// auto-map pre-check: an Inspector estimate, NOT an engine validation (up to Flowable 7.2 the
// REST API has no migration validator; on 8.0+ the engine's messages are listed as advice). Activities the engine can't auto-map get a targeted from→to
// dropdown; execute is enabled only once the current pre-check is clean. Execute is the one
// real engine call, sends EXACTLY what was pre-checked (+ the compare-and-set digest so a
// move since the pre-check is refused), and is never optimistic — it re-fetches on settle.
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import type { EngineDto, InstanceDetail } from '../api/model'
import { useDefinitionVersions, useMigrateExecute, useMigratePreview } from '../api/migrate'
import type { MigrationFinding, MigrationPreview, MigrationRequest } from '../api/migrate'
import { MappingEditor } from './MappingEditor'
import { compileMappings, parseMappingJson } from './mappingRules'
import type { ActivityPair } from './mappingRules'
import { VERBS } from '../actions/catalog'
import { businessKeyOrInstanceToken, useProdGuard } from '../actions/guard'
import { isReauthChallenge, problemBanner } from '../actions/problem'
import { ReauthNotice, useReauthStale } from '../actions/ReauthNotice'
import { GuardFields, tokenLabel } from '../components/GuardFields'
import { ModalShell } from '../components/ModalShell'
import { useToast } from '../components/toast'

interface Props {
  engineId: string
  instanceId: string
  vitals: InstanceDetail
  engine?: EngineDto
  onClose: () => void
}

const meta = VERBS.migrate

// The estimate label the findings block MUST carry (INSTANCE-MIGRATION.md §14.4): a finding
// is the Inspector's own shallow model comparison, never the engine's verdict. Kept next to
// the findings themselves — the §5 banner states the same thing for the plan as a whole.
const ESTIMATE_LABEL = 'BFF estimate — the engine is the only ground truth at execute.'

/** Word, not hue: a finding marker stays readable without the callout color. */
function severityWord(severity: string | undefined): string {
  if (severity === 'BLOCKER_ADVICE') return 'blocker'
  if (severity === 'WARNING') return 'warning'
  if (severity === 'INFO') return 'info'
  return severity ?? 'finding'
}

/**
 * Typed findings rendered by severity (§14.3). Advisory only: nothing here enables, disables
 * or reorders a single tier-3 rail — the IRREVERSIBLE badge, reason, typed prod token, CAS
 * digest and the ADMIN floor behave identically whether this list is empty or full.
 */
function FindingList({ findings }: { findings: MigrationFinding[] }) {
  return (
    <ul className="finding-list">
      {findings.map((f, i) => (
        <li key={`${f.code ?? 'finding'}-${f.activityId ?? 'instance'}-${String(i)}`}>
          <code className="finding-code">{f.code}</code>{' '}
          {/* Instance-level findings carry a JSON `null` activityId, which the generated type
              models as optional — hence the typeof check, not a `!== undefined` one. */}
          <span className="finding-severity">{severityWord(f.severity)}</span>{' '}
          {typeof f.activityId === 'string' && f.activityId !== '' && (
            <>
              <strong>{f.activityId}</strong>{' '}
            </>
          )}
          <span className="finding-detail">{f.detail}</span>
        </li>
      ))}
    </ul>
  )
}

/**
 * What Flowable's own validator said about the document shown (8.0+ only, #968). Advice next
 * to the Inspector's findings: it never unlocks or blocks the migrate button.
 */
function EngineValidatorResult({ messages }: { messages: string[] }) {
  const count = messages.length
  return (
    <div
      className={count > 0 ? 'callout callout-amber' : 'callout callout-info'}
      role="group"
      aria-label="Flowable validator result"
    >
      <p className="finding-heading">
        {count === 0
          ? 'Flowable’s validator reported no problems'
          : `Flowable’s validator reported ${String(count)} message${count === 1 ? '' : 's'}`}
      </p>
      {count > 0 && (
        <ul className="finding-list">
          {messages.map((message, i) => (
            <li key={`${String(i)}-${message}`}>{message}</li>
          ))}
        </ul>
      )}
      {/* finding-detail inherits the callout's own text colour (contrast in both themes). */}
      <p className="finding-heading">
        <span className="finding-detail">
          Advisory. The engine can still reject this migration when you execute.
        </span>
      </p>
    </div>
  )
}

export function MigrateModal({ engineId, instanceId, vitals, engine, onClose }: Props) {
  const toast = useToast()
  const definitionKey = vitals.definitionKey
  const currentDefinitionId = vitals.processDefinitionId
  const versions = useDefinitionVersions(engineId, definitionKey)
  const previewM = useMigratePreview(engineId, instanceId)
  const executeM = useMigrateExecute(engineId, instanceId)

  const [targetDefinitionId, setTargetDefinitionId] = useState<string | undefined>(undefined)
  const [pairs, setPairs] = useState<ActivityPair[]>([])
  const [expertText, setExpertText] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [preview, setPreview] = useState<MigrationPreview | null>(null)

  const environment = engine?.environment
  const prod = environment?.toLowerCase() === 'prod'
  const auditPath = `/inspect/${engineId}/${encodeURIComponent(instanceId)}?tab=audit`
  // PROD typed-token gate: the business key, else the instance id. Called unconditionally
  // (hooks rule) even though the fields only render in step 2, below.
  const { expectedToken, tokenName } = businessKeyOrInstanceToken(vitals.businessKey, instanceId)
  const guard = useProdGuard({
    reasonRule: { required: true, minLength: 10 },
    environment,
    expectedToken,
  })
  // Dangerous-set freshness (IDP-SECURITY.md §5, issue #295): migrate is tier-3 like the
  // DestructiveModal verbs, so it gets the same pre-emptive /api/me hint check (called
  // unconditionally — hooks rule — even though it only gates the execute step below; preview
  // is deliberately never gated, matching the BFF's reauth.enforce() placement in
  // MigrationService.execute()).
  const reauthStale = useReauthStale()

  // Default the target to the latest version that is NOT the instance's current one.
  // Memoized so the default-target effect doesn't re-run on every render.
  const targetChoices = useMemo(
    () => (versions.data?.versions ?? []).filter((v) => v.definitionId !== currentDefinitionId),
    [versions.data, currentDefinitionId],
  )
  useEffect(() => {
    if (targetDefinitionId === undefined && targetChoices.length > 0) {
      const latest = targetChoices.find((v) => v.latest === true) ?? targetChoices[0]
      if (latest.definitionId !== undefined) setTargetDefinitionId(latest.definitionId)
    }
  }, [targetChoices, targetDefinitionId])

  const submit = expertText === null ? compileMappings(pairs) : parseMappingJson(expertText)

  const check = () => {
    if (targetDefinitionId === undefined || !submit.ok) return
    const request: MigrationRequest = {
      toDefinitionId: targetDefinitionId,
      mappings: submit.mappings,
    }
    previewM.mutate(request, {
      onSuccess: (result) => {
        executeM.reset()
        setPreview(result)
        setDirty(false)
      },
    })
  }

  // ---- Step 2: the pre-check result (mapping + verify) ----
  if (preview !== null) {
    // The from→to dropdown is offered ONLY where a mapping is the actual remedy, i.e. the
    // FLAGGED_UNMAPPED set. A SCOPE_COLLAPSE_TOKEN_LOSS blocker (§14.11) is also `blocker:true`
    // but no mapping can fix it — rendering a "choose target…" select for it would invite the
    // operator to try something the BFF says outright does not help.
    const flagged = (preview.activities ?? []).filter(
      (a) => a.blocker === true && a.status === 'FLAGGED_UNMAPPED',
    )
    const targets = preview.targetActivities ?? []
    const editorSources = flagged.flatMap((activity) => {
      const id = activity.fromActivityId
      if (id === undefined || id === '') return []
      return [{ id, name: activity.fromName, type: activity.fromType }]
    })
    const editorTargets = targets.flatMap((activity) => {
      const id = activity.id
      if (id === undefined || id === '') return []
      return [{ id, name: activity.name, type: activity.type }]
    })
    // Per-activity findings first (already in sorted-activity-id order), then the
    // instance-level ones (§14.8) — grouped by severity, loudest first.
    const allFindings: MigrationFinding[] = [
      ...(preview.activities ?? []).flatMap((a) => a.findings ?? []),
      ...(preview.findings ?? []),
    ]
    // Partitioned in ONE pass with an explicit `else`, so an unrecognized severity (a taxonomy
    // the BFF bumped ahead of this build) lands in the WARNING callout instead of rendering in
    // no callout and counting in no heading. Every branch fails toward VISIBLE — the same rule
    // `incidents/sections.ts` states: never silently drop.
    const blockerAdvice: MigrationFinding[] = []
    const warningFindings: MigrationFinding[] = []
    const infoFindings: MigrationFinding[] = []
    for (const f of allFindings) {
      if (f.severity === 'BLOCKER_ADVICE') blockerAdvice.push(f)
      else if (f.severity === 'INFO') infoFindings.push(f)
      else warningFindings.push(f)
    }

    const { reasonOk, tokenOk } = guard
    const problem = executeM.error?.problem
    // UNKNOWN outcome = the migrate may have reached the engine — never a resubmit.
    const dispatchedMaybe = problem !== undefined && problem.outcome === 'unknown'
    // Reactive half of the freshness check: the BFF's reauth.enforce() 401'd this exact
    // execute submit (the pre-emptive hint above may have missed a session that went stale
    // mid-modal). Either signal disables the confirm button and swaps in ReauthNotice.
    const reauthNeeded = reauthStale || (problem !== undefined && isReauthChallenge(problem))
    const canExecute =
      preview.executable === true &&
      !dirty &&
      submit.ok &&
      reasonOk &&
      tokenOk &&
      !executeM.isPending &&
      !dispatchedMaybe &&
      !reauthNeeded

    const execute = () => {
      if (!submit.ok) return
      const request: MigrationRequest = {
        toDefinitionId: targetDefinitionId,
        mappings: submit.mappings,
        reason: guard.reason.trim(),
        confirmToken: prod ? guard.typed : undefined,
        expectedFromDefinitionId: preview.fromDefinitionId,
        expectedActivityStateDigest: preview.activityStateDigest,
      }
      executeM.mutate(request, {
        onSuccess: (result) => {
          toast({
            kind: 'success',
            text: result.deltaStatement ?? 'Migrated — re-reading the instance.',
            auditPath,
          })
          onClose()
        },
      })
    }

    return (
      <ModalShell
        title="Migrate — check the mapping"
        environment={environment}
        onClose={onClose}
        footer={
          <>
            <button type="button" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                previewM.reset()
                executeM.reset()
                setPreview(null)
              }}
            >
              ← Change version
            </button>
            {preview.executable !== true || dirty ? (
              <button
                type="button"
                className="primary"
                disabled={previewM.isPending || !submit.ok}
                title={!submit.ok ? submit.reason : undefined}
                onClick={check}
              >
                {previewM.isPending ? 'Checking…' : 'Re-check mapping'}
              </button>
            ) : (
              <button
                type="button"
                className="danger"
                disabled={!canExecute}
                title={
                  reauthNeeded
                    ? 're-authenticate to enable — your sign-in is too old for this action'
                    : !reasonOk
                      ? 'a reason of at least 10 characters is required'
                      : !tokenOk
                        ? `type the ${tokenName} exactly to enable`
                        : dispatchedMaybe
                          ? 'outcome unknown — re-check the instance instead of resubmitting'
                          : undefined
                }
                onClick={execute}
              >
                {executeM.isPending
                  ? 'Migrating…'
                  : `Migrate ${expectedToken} to v${String(preview.toVersion ?? '?')}`}
              </button>
            )}
          </>
        }
      >
        <p className="verify-sentence">{preview.summary ?? 'The BFF returned no plan summary.'}</p>

        {/* The honesty banner. The BFF words it: it claims an engine check only when
            engineValidated is true (Flowable 8.0+, #968). */}
        <div className="callout callout-amber" role="alert">
          {preview.banner ??
            'Inspector pre-check — this is not a Flowable validation. The engine checks this only when you execute.'}
        </div>

        {preview.engineValidated === true && (
          <EngineValidatorResult messages={preview.engineMessages ?? []} />
        )}

        {blockerAdvice.length > 0 && (
          <div className="callout callout-prod" role="alert">
            {/* Two disjoint refusal grounds now share this severity (§14.11): "nothing sendable"
                and "the migrate would silently destroy live tokens". Each finding's own detail
                says which — the heading must not claim one of them for both. */}
            <p className="finding-heading">
              Blocked before the engine ({String(blockerAdvice.length)})
            </p>
            <FindingList findings={blockerAdvice} />
          </div>
        )}

        {flagged.length > 0 && (
          <div className="modal-field">
            <span className="verify-red">
              {String(flagged.length)} active activit
              {flagged.length === 1 ? 'y' : 'ies'} can’t be auto-mapped — pick a target for each:
            </span>
          </div>
        )}
        <MappingEditor
          sources={editorSources}
          targets={editorTargets}
          findings={allFindings}
          pairs={pairs}
          onPairsChange={(next) => {
            setPairs(next)
            setDirty(true)
          }}
          expertText={expertText}
          onExpertTextChange={(text) => {
            setExpertText(text)
            setDirty(true)
          }}
          diagrams={
            preview.fromDefinitionId !== undefined && targetDefinitionId !== undefined
              ? {
                  engineId,
                  fromDefinitionId: preview.fromDefinitionId,
                  toDefinitionId: targetDefinitionId,
                }
              : undefined
          }
        />

        {warningFindings.length > 0 && (
          <div className="callout callout-amber" role="alert">
            <p className="finding-heading">
              Migrates, but look first ({String(warningFindings.length)})
            </p>
            <FindingList findings={warningFindings} />
          </div>
        )}

        {infoFindings.length > 0 && (
          <div className="callout callout-info">
            <p className="finding-heading">
              Consequences of migrating this instance ({String(infoFindings.length)})
            </p>
            <FindingList findings={infoFindings} />
          </div>
        )}

        {allFindings.length > 0 && <p className="strip-note">{ESTIMATE_LABEL}</p>}

        <p className="reversibility-line">
          <span className={`reversibility rev-${meta.reversibility.toLowerCase()}`}>
            {meta.reversibility}
          </span>{' '}
          {meta.reversibilityNote}
          {preview.callActivityChildCount !== undefined && preview.callActivityChildCount > 0 && (
            <>
              {' '}
              <strong>
                +{String(preview.callActivityChildCount)} child instance(s) are NOT migrated
              </strong>{' '}
              (they keep their own definition).
            </>
          )}
        </p>

        {prod && (
          <div className="callout callout-prod" role="alert">
            This is a PRODUCTION engine.
          </div>
        )}

        <details className="exact-request">
          <summary>exact engine request</summary>
          <pre className="value-body">{JSON.stringify(preview.restBody ?? {}, null, 2)}</pre>
          <p className="value-muted">
            {preview.method ?? 'POST'} {preview.enginePath ?? ''} — the engine applies (or rejects)
            the whole document atomically.
          </p>
        </details>

        <GuardFields
          guard={guard}
          expectedToken={expectedToken}
          tokenFieldLabel={tokenLabel(tokenName, expectedToken, 'migrate')}
        />

        {reauthNeeded ? (
          <ReauthNotice />
        ) : (
          problem !== undefined && (
            <div className="error-banner" role="alert">
              {problemBanner(problem)}
            </div>
          )
        )}
      </ModalShell>
    )
  }

  // ---- Step 1: pick the target version ----
  return (
    <ModalShell
      title={`${meta.label} — ${meta.plain}`}
      environment={environment}
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="primary"
            disabled={targetDefinitionId === undefined || previewM.isPending || !submit.ok}
            onClick={check}
          >
            {previewM.isPending ? 'Checking…' : 'Check mapping →'}
          </button>
        </>
      }
    >
      <p className="modal-target-heading">
        Instance <code>{`${engineId}:${instanceId}`}</code>
        {vitals.definitionVersion !== undefined && (
          <>
            {' '}
            · currently on <code>v{String(vitals.definitionVersion)}</code>
          </>
        )}
      </p>
      <p className="strip-note">
        Nothing is migrated in this step — “Check mapping” compares the two versions’ activities.
        Flowable does the real check only when you execute.
      </p>

      <div className="modal-field">
        <span>Target version</span>
        {versions.isPending && <p className="zero-state">Loading deployed versions…</p>}
        {versions.isError && (
          <p className="strip-note">The version list could not be loaded — close and retry.</p>
        )}
        {versions.isSuccess && targetChoices.length === 0 && (
          <p className="zero-state">
            No other deployed version of <code>{definitionKey}</code> to migrate to.
          </p>
        )}
        {targetChoices.length > 0 && (
          <select
            aria-label="target version"
            value={targetDefinitionId ?? ''}
            onChange={(e) => {
              // A new target version invalidates the pre-check AND any mappings made for the
              // old target (a stale mapping must never carry to a different version).
              setTargetDefinitionId(e.target.value)
              setPreview(null)
              setPairs([])
              setExpertText(null)
              setDirty(false)
            }}
          >
            {targetChoices.map((v) => (
              <option key={v.definitionId} value={v.definitionId ?? ''}>
                v{String(v.version ?? '?')}
                {v.latest === true ? ' (latest)' : ''} · {String(v.runningInstanceCount ?? 0)}{' '}
                running
              </option>
            ))}
          </select>
        )}
        {definitionKey !== undefined && definitionKey !== '' && (
          <p className="strip-note">
            <Link to={`/definitions/${engineId}/${encodeURIComponent(definitionKey)}/versions`}>
              See all versions &amp; running counts ↗
            </Link>
          </p>
        )}
      </div>

      {previewM.error !== null && (
        <div className="error-banner" role="alert">
          {problemBanner(previewM.error.problem)}
        </div>
      )}
    </ModalShell>
  )
}
