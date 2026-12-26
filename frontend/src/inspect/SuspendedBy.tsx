import { useQuery } from '@tanstack/react-query'
import { fetchInstanceAudit } from '../api/queries'
import { Ts } from '../lib/Ts'

/** The page size of GET /api/instances/{engineId}/{id}/audit (newest first). */
const AUDIT_PAGE = 50

const NOT_RECORDED =
  'The engine does not record who did it. If the whole definition was suspended through this tool, the Ops log shows that.'

/**
 * Who suspended this instance (#996). Only this tool's audit log can answer: the engine records
 * neither the actor nor the time. The cache key is the Audit tab's, so an action refreshes both.
 */
export function SuspendedBy({ engineId, instanceId }: { engineId: string; instanceId: string }) {
  const audit = useQuery({
    queryKey: ['audit', engineId, instanceId],
    queryFn: () => fetchInstanceAudit(engineId, instanceId),
    enabled: true,
  })
  // A failed read is no evidence that there is no record.
  if (audit.data === undefined) return null
  // The newest action that set the state, or may have. Only a confirmed `activate` lifts a
  // suspend: the instance is suspended now, so an unconfirmed one most likely never applied.
  const last = audit.data.find(
    (row) =>
      (row.action === 'suspend' && (row.outcome === 'ok' || row.outcome === 'unknown')) ||
      (row.action === 'activate' && row.outcome === 'ok'),
  )
  if (last?.action === 'suspend') {
    return (
      <p className="waiting-for">
        Suspended by {last.actor} · <Ts iso={last.ts} relative />
        {last.outcome === 'unknown' && ' (outcome not confirmed)'}
      </p>
    )
  }
  // The present suspension came after that activate, and from elsewhere.
  if (last?.action === 'activate') {
    return (
      <p className="waiting-for">
        This tool last activated this instance ({last.actor} · <Ts iso={last.ts} relative />) and
        has no record of the present suspension. {NOT_RECORDED}
      </p>
    )
  }
  return (
    <p className="waiting-for">
      {audit.data.length >= AUDIT_PAGE
        ? `The latest ${String(AUDIT_PAGE)} actions on this instance hold no suspend. Search the Ops log for an older one.`
        : `This tool has no record of suspending this instance, alone or in a bulk job. ${NOT_RECORDED}`}
    </p>
  )
}
