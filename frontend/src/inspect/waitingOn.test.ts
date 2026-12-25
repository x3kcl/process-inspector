// #872: the vitals header says what an ACTIVE instance waits on, who holds it and since when.
// Pure rung: describeWaits turns the vitals (current activities, wait states, external-worker
// count) plus the optional task list into one line per thing the instance waits on.
import { describe, expect, it } from 'vitest'
import type { InstanceDetail, TaskDto } from '../api/model'
import { describeWaits } from './waitingOn'

const NOW = Date.parse('2026-12-25T10:00:00Z')
const DAY_MS = 86_400_000
const CREATED_32D_AGO = new Date(NOW - 32 * DAY_MS).toISOString()

const AT_USER_TASK: InstanceDetail = {
  status: 'ACTIVE',
  currentActivities: [
    {
      activityId: 'verifyIncome',
      activityName: 'Income verification',
      activityType: 'userTask',
      startTime: CREATED_32D_AGO,
    },
  ],
}

function task(overrides: Partial<TaskDto>): TaskDto {
  return { id: 't1', taskDefinitionKey: 'verifyIncome', createTime: CREATED_32D_AGO, ...overrides }
}

const texts = (vitals: InstanceDetail, tasks?: TaskDto[]) =>
  describeWaits(vitals, tasks, NOW).map((line) => line.text)

describe('describeWaits — user tasks', () => {
  it('names the task, its assignee and its age', () => {
    expect(texts(AT_USER_TASK, [task({ assignee: 'kermit' })])).toEqual([
      "user task 'Income verification' · held by kermit · since 32d",
    ])
  })

  it('hands the page the lead and the start time separately, for a live timestamp', () => {
    expect(describeWaits(AT_USER_TASK, [task({ assignee: 'kermit' })], NOW)).toEqual([
      {
        lead: "user task 'Income verification' · held by kermit",
        time: { label: 'since', iso: CREATED_32D_AGO },
        text: "user task 'Income verification' · held by kermit · since 32d",
      },
    ])
  })

  it('says unassigned when the open task has no assignee', () => {
    expect(texts(AT_USER_TASK, [task({})])).toEqual([
      "user task 'Income verification' · unassigned · since 32d",
    ])
  })

  it('leaves the holder out while the tasks are not loaded — it never blocks the line', () => {
    expect(texts(AT_USER_TASK, undefined)).toEqual(["user task 'Income verification' · since 32d"])
  })

  it('ignores completed tasks and tasks of another activity', () => {
    const tasks = [
      task({ id: 'done', assignee: 'gonzo', endTime: '2026-12-01T00:00:00Z' }),
      task({ id: 'other', assignee: 'fozzie', taskDefinitionKey: 'somethingElse' }),
      task({ id: 'open', assignee: 'kermit' }),
    ]
    expect(texts(AT_USER_TASK, tasks)).toEqual([
      "user task 'Income verification' · held by kermit · since 32d",
    ])
  })

  it('leaves the holder out when no open task matches the activity', () => {
    expect(texts(AT_USER_TASK, [])).toEqual(["user task 'Income verification' · since 32d"])
  })

  it('counts a multi-instance task: every holder once, the unassigned ones, the oldest age', () => {
    const tasks = [
      task({ id: 'a', assignee: 'kermit', createTime: new Date(NOW - 2 * DAY_MS).toISOString() }),
      task({ id: 'b', assignee: 'kermit', createTime: new Date(NOW - 5 * DAY_MS).toISOString() }),
      task({ id: 'c', assignee: 'fozzie', createTime: new Date(NOW - 3 * DAY_MS).toISOString() }),
      task({ id: 'd', createTime: new Date(NOW - 4 * DAY_MS).toISOString() }),
    ]
    expect(texts(AT_USER_TASK, tasks)).toEqual([
      "user task 'Income verification' · 4 open tasks · held by kermit, fozzie · 1 unassigned · since 5d",
    ])
  })
})

describe('describeWaits — timers, subscriptions, other activities', () => {
  it('gives a timer its due date and the name of the activity it sits on', () => {
    const vitals: InstanceDetail = {
      currentActivities: [
        {
          activityId: 'cooling',
          activityName: 'Cooling-off',
          activityType: 'intermediateCatchEvent',
        },
      ],
      waitingFor: [{ kind: 'TIMER', activityId: 'cooling', dueDate: '2026-12-28T10:00:00Z' }],
    }
    expect(describeWaits(vitals, undefined, NOW)).toEqual([
      {
        lead: "timer at 'Cooling-off'",
        time: { label: 'due', iso: '2026-12-28T10:00:00Z' },
        text: "timer at 'Cooling-off' · due 2026-12-28T10:00:00Z",
      },
    ])
  })

  it('keeps a boundary timer as its own line next to the task it guards', () => {
    const vitals: InstanceDetail = {
      ...AT_USER_TASK,
      waitingFor: [{ kind: 'TIMER', activityId: 'escalate', dueDate: '2026-12-28T10:00:00Z' }],
    }
    expect(texts(vitals, [task({ assignee: 'kermit' })])).toEqual([
      "user task 'Income verification' · held by kermit · since 32d",
      'timer at escalate · due 2026-12-28T10:00:00Z',
    ])
  })

  it('names a message and a signal subscription, with the age when the engine gave one', () => {
    const vitals: InstanceDetail = {
      waitingFor: [
        { kind: 'MESSAGE', name: 'paymentReceived', createdTime: '2026-12-25T07:00:00Z' },
        { kind: 'SIGNAL', name: 'marketOpen' },
        { name: 'noKind' },
      ],
    }
    expect(texts(vitals)).toEqual([
      "message 'paymentReceived' · since 3h 0m",
      "signal 'marketOpen'",
      "event 'noKind'",
    ])
  })

  it("says 'called process' for a call activity", () => {
    const vitals: InstanceDetail = {
      currentActivities: [
        {
          activityId: 'callScoring',
          activityName: 'Scoring',
          activityType: 'callActivity',
          startTime: '2026-12-25T09:00:00Z',
        },
      ],
    }
    expect(texts(vitals)).toEqual(["called process 'Scoring' · since 1h 0m"])
  })

  it("says 'external worker' for an external-worker task, once", () => {
    const vitals: InstanceDetail = {
      externalWorkerJobs: 1,
      currentActivities: [
        {
          activityId: 'fetch',
          activityName: 'Fetch score',
          activityType: 'externalWorkerServiceTask',
        },
      ],
    }
    expect(texts(vitals)).toEqual(["external worker 'Fetch score'"])
  })

  it('still says external worker when the jobs are known but the activity type is not', () => {
    const vitals: InstanceDetail = {
      externalWorkerJobs: 2,
      currentActivities: [{ activityId: 'fetch' }],
    }
    expect(texts(vitals)).toEqual(["activity 'fetch'", 'external worker · 2 jobs'])
    expect(texts({ externalWorkerJobs: 1 })).toEqual(['external worker · 1 job'])
  })

  it('reads any other activity type as words and falls back to the id for the name', () => {
    const vitals: InstanceDetail = {
      currentActivities: [
        { activityId: 'charge', activityName: 'Charge card', activityType: 'serviceTask' },
        { activityId: 'wait', activityType: 'receiveTask' },
      ],
    }
    expect(texts(vitals)).toEqual(["service task 'Charge card'", "receive task 'wait'"])
  })

  it('is empty when nothing is current — an ended instance gets no line', () => {
    expect(describeWaits({ status: 'COMPLETED' }, undefined, NOW)).toEqual([])
    expect(
      describeWaits({ currentActivities: [], waitingFor: [], externalWorkerJobs: 0 }, [], NOW),
    ).toEqual([])
  })
})
