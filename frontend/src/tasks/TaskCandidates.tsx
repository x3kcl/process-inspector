// Who may take a task that nobody holds (#992): the candidate users and groups of one open task,
// read from its identity links. Used by the Tasks tab of an instance (TaskCandidates, at once)
// and by the task browser (TaskCandidatesToggle, on demand per row).
import { useQuery } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { api, ApiError } from '../api/client'
import type { components } from '../api/schema'

type IdentityLink = components['schemas']['IdentityLinkRow']

interface Props {
  engineId: string
  taskId: string
  taskName?: string
  /** Query key prefix the links live under, so what refreshes the task list refreshes them too. */
  scope: readonly string[]
}

const taskLabel = ({ taskId, taskName }: Props) => `${taskName ?? 'task'} (${taskId})`

/** Assignee, owner and participant links are not candidates; only type "candidate" is. */
function candidates(links: IdentityLink[], family: 'users' | 'groups'): string {
  return links
    .filter((link) => link.type === 'candidate' && link.family === family)
    .map((link) => link.identityId ?? '')
    .join(', ')
}

export function TaskCandidates(props: Props) {
  const { engineId, taskId, scope } = props
  const query = useQuery({
    queryKey: [...scope, 'candidates', engineId, taskId],
    queryFn: async (): Promise<IdentityLink[]> => {
      const { data, error, response } = await api.GET(
        '/api/tasks/{engineId}/{taskId}/identitylinks',
        { params: { path: { engineId, taskId } } },
      )
      if (data === undefined) throw new ApiError(response.status, error)
      return data
    },
  })
  if (query.isPending) return <div className="value-muted">Loading candidates…</div>
  // Before the data: after a failed repeat read the older answer is not shown as the current one.
  if (query.isError) {
    return (
      <div>
        Candidates unavailable: {query.error.message}{' '}
        <button
          type="button"
          className="row-action"
          aria-label={`Retry reading candidates of ${taskLabel(props)}`}
          onClick={() => {
            void query.refetch()
          }}
        >
          Retry
        </button>
      </div>
    )
  }
  const groups = candidates(query.data, 'groups')
  const users = candidates(query.data, 'users')
  if (groups === '' && users === '') {
    return <div>No candidate user or group is set on this task.</div>
  }
  return (
    <>
      {groups !== '' && <div>Candidate groups: {groups}</div>}
      {users !== '' && <div>Candidate users: {users}</div>}
    </>
  )
}

/** The same behind a button; the links are read when it is opened, and the result is announced. */
export function TaskCandidatesToggle(props: Props) {
  const [open, setOpen] = useState(false)
  const panelId = useId()
  return (
    <>
      <button
        type="button"
        className="row-action"
        aria-label={`Candidates of ${taskLabel(props)}`}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => {
          setOpen(!open)
        }}
      >
        Candidates
      </button>
      {open && (
        <div id={panelId} role="status">
          <TaskCandidates {...props} />
        </div>
      )}
    </>
  )
}
