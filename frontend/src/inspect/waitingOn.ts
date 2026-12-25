import type { InstanceDetail, TaskDto } from '../api/model'

/** One line of the vitals header's "Waiting on" entry (SPEC §4). */
export interface WaitLine {
  /** What it waits on and who holds it — everything except the time. */
  lead: string
  /** The time the page renders with `Ts`: a wait's start (`since`) or a timer's due date (`due`). */
  time?: { label: 'since' | 'due'; iso: string }
  /** The whole line as plain text: lead, then the age (`since 32d`) or the due stamp. */
  text: string
}

/* eslint-disable @typescript-eslint/no-unused-vars -- RED stub */
export function describeWaits(
  vitals: InstanceDetail,
  tasks: TaskDto[] | undefined,
  nowMs: number,
): WaitLine[] {
  // RED stub (#872): the behaviour lands in the next commit.
  return []
}
