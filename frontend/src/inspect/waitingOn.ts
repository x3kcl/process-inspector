import type { InstanceDetail, TaskDto } from '../api/model'
import { formatSeconds } from '../lib/format'

/** One line of the vitals header's "Waiting on" entry (SPEC §4). */
export interface WaitLine {
  /** What it waits on and who holds it — everything except the time. */
  lead: string
  /** The time the page renders with `Ts`: a wait's start (`since`) or a timer's due date (`due`). */
  time?: { label: 'since' | 'due'; iso: string }
  /** The whole line as plain text: lead, then the age (`since 32d`) or the due stamp. */
  text: string
}

const SEP = ' · '

/** Flowable's activity types that read better as something else than their split words. */
const TYPE_WORDS: Record<string, string> = { callActivity: 'called process' }

function typeWords(activityType: string | undefined): string {
  if (activityType === undefined) return 'activity'
  if (activityType.startsWith('externalWorker')) return 'external worker'
  return TYPE_WORDS[activityType] ?? activityType.replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`)
}

function line(lead: string, time: WaitLine['time'], nowMs: number): WaitLine {
  if (time === undefined) return { lead, text: lead }
  const stamp =
    time.label === 'due'
      ? time.iso
      : formatSeconds(Math.max(0, Math.round((nowMs - Date.parse(time.iso)) / 1000)))
  return { lead, time, text: `${lead}${SEP}${time.label} ${stamp}` }
}

const since = (iso: string | undefined): WaitLine['time'] =>
  iso === undefined ? undefined : { label: 'since', iso }

/** Who holds the open tasks of one user-task activity; empty when none is known. */
function holders(open: TaskDto[]): string[] {
  if (open.length === 0) return []
  const assignees = [...new Set(open.flatMap((task) => task.assignee ?? []))]
  const unassigned = open.filter((task) => task.assignee === undefined).length
  if (open.length === 1) return [assignees.length === 1 ? `held by ${assignees[0]}` : 'unassigned']
  return [
    `${String(open.length)} open tasks`,
    ...(assignees.length > 0 ? [`held by ${assignees.join(', ')}`] : []),
    ...(unassigned > 0 ? [`${String(unassigned)} unassigned`] : []),
  ]
}

/**
 * What an instance waits on, one line per thing (SPEC §4 vitals header): each current
 * activity no wait state names — a user task with its holder from `tasks` (left out while
 * `tasks` is undefined, so the line never waits for that fetch) — then each wait state
 * (timer, message/signal subscription), then the external-worker jobs no activity explains.
 */
export function describeWaits(
  vitals: InstanceDetail,
  tasks: TaskDto[] | undefined,
  nowMs: number,
): WaitLine[] {
  const activities = vitals.currentActivities ?? []
  const waits = vitals.waitingFor ?? []
  const waitedAt = new Set(waits.map((wait) => wait.activityId))

  const activityLines = activities
    .filter((activity) => !waitedAt.has(activity.activityId))
    .map((activity) => {
      const lead = `${typeWords(activity.activityType)} '${activity.activityName ?? activity.activityId ?? '?'}'`
      if (activity.activityType !== 'userTask') return line(lead, since(activity.startTime), nowMs)
      const open = (tasks ?? []).filter(
        (task) => task.taskDefinitionKey === activity.activityId && task.endTime === undefined,
      )
      const oldest = open
        .flatMap((task) => task.createTime ?? [])
        .sort()
        .at(0)
      return line([lead, ...holders(open)].join(SEP), since(oldest ?? activity.startTime), nowMs)
    })

  const waitLines = waits.map((wait) => {
    const at = activities.find((activity) => activity.activityId === wait.activityId)
    const where =
      wait.activityId === undefined
        ? ''
        : ` at ${at?.activityName !== undefined ? `'${at.activityName}'` : wait.activityId}`
    if (wait.kind === 'TIMER') {
      const due = wait.dueDate
      return line(
        `timer${where}`,
        due === undefined ? undefined : { label: 'due', iso: due },
        nowMs,
      )
    }
    const lead = `${(wait.kind ?? 'event').toLowerCase()} '${wait.name ?? '?'}'${where}`
    return line(lead, since(wait.createdTime), nowMs)
  })

  const jobs = vitals.externalWorkerJobs ?? 0
  const explained = activities.some((activity) =>
    activity.activityType?.startsWith('externalWorker'),
  )
  const workerLines =
    jobs > 0 && !explained
      ? [line(`external worker${SEP}${String(jobs)} job${jobs === 1 ? '' : 's'}`, undefined, nowMs)]
      : []

  return [...activityLines, ...waitLines, ...workerLines]
}
