// The Tier-3 confirmation for the error-class group retry (v1.x #1). Deliberately NOT the
// tier-4 "type the count" wizard: the member list is re-resolved SERVER-SIDE at dispatch,
// so a typed count would attest a number that may already be stale — the stable typed
// token on PROD is the definition key instead (corrective-actions §3 still holds: bulk on
// prod never dispatches on a bare confirm). The modal restates the signature, the scope
// and the card's count as a lower-bound-honest context line; the BINDING count is the
// resolved one reported back on the job itself.
import type { EngineDto, ErrorGroup } from '../api/model'
import { useSubmitBulkErrorClass } from '../api/bulk'
import { useQueryClient } from '@tanstack/react-query'
import { reasonRule } from '../actions/catalog'
import { useProdGuard } from '../actions/guard'
import { isReauthChallenge, problemBanner } from '../actions/problem'
import { ReauthNotice, useReauthStale } from '../actions/ReauthNotice'
import { bulkCapNote, reversibilityNote } from '../bulk/intersection'
import { ActionHint } from '../components/ActionHint'
import { GuardFields, tokenLabel } from '../components/GuardFields'
import { ModalShell } from '../components/ModalShell'
import { TicketField, ticketValue } from '../components/TicketField'
import { useToast } from '../components/toast'
import { useOpsDrawer } from '../ops/drawerState'

interface Props {
  group: ErrorGroup
  engineId: string
  engine: EngineDto | undefined
  definitionKey: string
  /**
   * Numeric deployed version (the card chip's vN) — omit to retry the whole definition
   * across EVERY deployed version in one job (#105 remainder), rather than one defKey:vN
   * slice at a time. The BFF already resolves an omitted version to every deployed
   * definition ID for the key.
   */
  version: number | undefined
  /** The card's count for this scope — failure-lane total, shown as context (≥ when truncated). */
  count: number
  lowerBound: boolean
  onClose: () => void
  /** The accepted job, so the opener can keep its result in view (#994). */
  onSubmitted?: (jobId: string) => void
}

export function RetryGroupModal({
  group,
  engineId,
  engine,
  definitionKey,
  version,
  count,
  lowerBound,
  onClose,
  onSubmitted,
}: Props) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const drawer = useOpsDrawer()
  const submit = useSubmitBulkErrorClass()
  const environment = engine?.environment
  const prod = environment?.toLowerCase() === 'prod'
  const guard = useProdGuard({
    reasonRule: reasonRule(3, environment),
    environment,
    expectedToken: definitionKey,
  })
  const { reasonOk, tokenOk } = guard
  const coordinatesOk = group.signatureHash !== undefined && group.algoVersion !== undefined
  // UNKNOWN outcome ⇒ the job may exist server-side — never resubmit from this modal
  // (corrective-actions §4). Refusals (4xx) leave the button usable after an edit.
  const problem = submit.error?.problem
  const dispatchedMaybe = problem !== undefined && problem.outcome === 'unknown'
  // Dangerous-set freshness (IDP-SECURITY.md §5): bulk submit is challenged regardless of verb
  // tier — pre-empt at open via the /api/me hint, or react to the 401 reauth-required answer.
  const reauthNeeded = useReauthStale() || (problem !== undefined && isReauthChallenge(problem))
  const prefix = lowerBound ? '≥ ' : ''
  const versionLabel = version === undefined ? '(all versions)' : `v${String(version)}`

  const confirm = () => {
    submit.mutate(
      {
        signatureHash: group.signatureHash,
        algoVersion: group.algoVersion,
        processDefinitionKey: definitionKey,
        definitionVersion: version,
        engineId,
        reason: guard.reason.trim(),
        ticketId: ticketValue(guard.ticket),
      },
      {
        onSuccess: (job) => {
          toast({
            kind: 'success',
            text: `Group retry dispatched — ${String(job.totalItems ?? 0)} dead-lettered instance${
              job.totalItems === 1 ? '' : 's'
            } resolved server-side. Progress in the operations drawer.`,
          })
          // The handoff: drawer open, focused on the fresh job. Counts refresh again
          // when the job settles (OpsDrawer watches the transition) — no optimistic state.
          if (job.id !== undefined) {
            drawer.focusJob(job.id)
            onSubmitted?.(job.id)
          }
          void queryClient.invalidateQueries({ queryKey: ['triage'] })
          onClose()
        },
      },
    )
  }

  const shortReason = reauthNeeded
    ? 'Blocked: re-authenticate to enable — sign-in too old'
    : !coordinatesOk
      ? 'Group stale — refresh the landing'
      : !reasonOk
        ? 'Reason too short — 10+ characters'
        : !tokenOk
          ? `Type ${definitionKey} to enable`
          : dispatchedMaybe
            ? 'Blocked: previous attempt outcome unknown — do not resubmit'
            : undefined
  const longDetail = !coordinatesOk
    ? 'this group is missing its signature coordinates — refresh the landing'
    : !reasonOk
      ? 'a reason of at least 10 characters is required'
      : !tokenOk
        ? 'type the definition key exactly to enable'
        : undefined

  const footer = (
    <>
      <button type="button" onClick={onClose}>
        Cancel
      </button>
      <div className="action-slot">
        <button
          type="button"
          className="danger"
          disabled={
            !reasonOk ||
            !tokenOk ||
            !coordinatesOk ||
            submit.isPending ||
            dispatchedMaybe ||
            reauthNeeded
          }
          aria-describedby={shortReason !== undefined ? 'retry-group-submit-hint' : undefined}
          title={longDetail}
          onClick={confirm}
        >
          {submit.isPending ? 'Dispatching…' : `Retry group — ${definitionKey} ${versionLabel}`}
        </button>
        {shortReason !== undefined && (
          <ActionHint id="retry-group-submit-hint" text={shortReason} tone="gate" />
        )}
      </div>
    </>
  )

  return (
    <ModalShell
      title="Retry group — run every failed step in this error class again"
      environment={environment}
      onClose={onClose}
      footer={footer}
    >
      <div className="modal-target">
        <p className="modal-target-heading">
          On <strong>{engine?.name ?? engineId}</strong>
          {prod && ' — a PRODUCTION engine'}:
        </p>
        <p>
          <code>{definitionKey}</code> {versionLabel} · error class{' '}
          <code>{group.exceptionClass ?? '(unknown exception)'}</code>
        </p>
        <p className="normalized-message">{group.normalizedMessage ?? '(no message)'}</p>
        <p className="strip-note">
          The card shows {prefix}
          {count} failing instance{count === 1 ? '' : 's'} in this scope. The retry targets the ones{' '}
          <strong>currently dead-lettered</strong> — the member list is resolved server-side at
          dispatch (instances that drained or still hold retries are left alone), and the job
          reports the exact resolved count. Protected cases in this group are skipped.
          {version === undefined && (
            <>
              {' '}
              This covers <strong>every deployed version</strong> of {definitionKey}, not just one.
            </>
          )}
        </p>
      </div>

      <p className="strip-note">{reversibilityNote('retry-job')}</p>
      {/* W2 #5 (R-NFR-01): the group door shares the 200 cap; the bigger door is named. */}
      <p className="strip-note">{bulkCapNote('selection')}</p>

      <GuardFields
        guard={guard}
        reasonLabel="Why are you doing this? (required, 10+ characters — saved to the audit trail on every item)"
        expectedToken={definitionKey}
        tokenFieldLabel={tokenLabel('definition key', definitionKey)}
      />

      <TicketField value={guard.ticket} onChange={guard.setTicket} />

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
