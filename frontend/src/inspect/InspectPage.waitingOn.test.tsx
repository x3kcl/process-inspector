// @vitest-environment jsdom
// #872: the vitals header of an ACTIVE instance says what it waits on, who holds it and since
// when. The holder comes from the Tasks segment, fetched for the header ONLY when a current
// activity is a user task; every other instance state keeps its header as it was.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InstanceDetail, InstanceTasks } from '../api/model'

vi.mock('../api/useEngines', () => ({
  useEngines: () => ({
    data: [{ id: 'engine-a', name: 'Engine A', environment: 'dev' }],
    isPending: false,
    isSuccess: true,
  }),
}))

const fetchInstanceTasks = vi.fn<() => Promise<InstanceTasks>>()
vi.mock('../api/queries', async () => {
  const actual = await vi.importActual<typeof import('../api/queries')>('../api/queries')
  return { ...actual, fetchInstanceTasks: () => fetchInstanceTasks() }
})

let vitalsData: InstanceDetail
vi.mock('./useInstanceQueries', async () => {
  const actual =
    await vi.importActual<typeof import('./useInstanceQueries')>('./useInstanceQueries')
  return {
    ...actual,
    useInstanceVitals: () => ({ data: vitalsData, isPending: false, isError: false, error: null }),
    useInstanceDiagram: () => ({
      data: undefined,
      isPending: false,
      isError: true,
      error: new Error('not needed for this test'),
    }),
  }
})

import { InspectPage } from './InspectPage'

afterEach(() => {
  cleanup()
  fetchInstanceTasks.mockReset()
})

const BASE: InstanceDetail = {
  engineId: 'engine-a',
  processInstanceId: 'pi-1',
  startTime: '2026-07-01T10:00:00Z',
}
const USER_TASK = {
  activityId: 'verifyIncome',
  activityName: 'Income verification',
  activityType: 'userTask',
  startTime: '2026-07-01T10:00:00Z',
}

function renderPage() {
  // Every query the page mounts on its own stays disabled (as in InspectPage.test.tsx); the
  // header's tasks query sets `enabled` itself, which is exactly what these cases observe.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/inspect/engine-a/pi-1']}>
        <main>
          <Routes>
            <Route path="/inspect/:engineId/:instanceId" element={<InspectPage />} />
          </Routes>
        </main>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const waitingOn = () => document.querySelector('.waiting-for')?.textContent ?? ''

describe('InspectPage — what an ACTIVE instance waits on (#872)', () => {
  it('shows the user task with its holder, from one tasks fetch', async () => {
    vitalsData = { ...BASE, status: 'ACTIVE', currentActivities: [USER_TASK] }
    fetchInstanceTasks.mockResolvedValue({
      tasks: [
        {
          id: 't1',
          taskDefinitionKey: 'verifyIncome',
          assignee: 'kermit',
          createTime: '2026-07-01T10:00:00Z',
        },
      ],
    })
    renderPage()

    // The line is there before the holder is known — the tasks fetch never blocks it.
    expect(waitingOn()).toContain("Waiting on: user task 'Income verification' · since ")
    await waitFor(() => {
      expect(waitingOn()).toContain("user task 'Income verification' · held by kermit · since ")
    })
    expect(fetchInstanceTasks).toHaveBeenCalledTimes(1)
    // Folded into the one line: the bare name list is gone.
    expect(screen.queryByText('Currently at')).toBeNull()
  })

  it('says unassigned when nobody holds the task', async () => {
    vitalsData = { ...BASE, status: 'ACTIVE', currentActivities: [USER_TASK] }
    fetchInstanceTasks.mockResolvedValue({
      tasks: [{ id: 't1', taskDefinitionKey: 'verifyIncome' }],
    })
    renderPage()

    await waitFor(() => {
      expect(waitingOn()).toContain("user task 'Income verification' · unassigned")
    })
  })

  it('does not fetch the tasks when no user task is current', () => {
    vitalsData = {
      ...BASE,
      status: 'ACTIVE',
      currentActivities: [
        {
          activityId: 'cooling',
          activityName: 'Cooling-off',
          activityType: 'intermediateCatchEvent',
        },
      ],
      waitingFor: [{ kind: 'TIMER', activityId: 'cooling', dueDate: '2026-12-28T10:00:00Z' }],
    }
    renderPage()

    expect(waitingOn()).toContain("Waiting on: timer at 'Cooling-off' · due ")
    expect(waitingOn()).not.toContain('Waiting for')
    expect(fetchInstanceTasks).not.toHaveBeenCalled()
  })

  it('leaves a FAILED instance as it was: the name list, no tasks fetch', () => {
    vitalsData = {
      ...BASE,
      status: 'FAILED',
      currentActivities: [USER_TASK, { activityId: 'charge', activityName: 'Charge card' }],
      whyStuck: { deadLetterJobs: 1, failingActivityId: 'charge' },
    }
    renderPage()

    expect(screen.getByText('Currently at').parentElement?.textContent).toBe(
      'Currently atIncome verification, Charge card',
    )
    expect(waitingOn()).toBe('')
    expect(fetchInstanceTasks).not.toHaveBeenCalled()
  })

  it('shows no waiting line for an ended instance', () => {
    vitalsData = { ...BASE, status: 'COMPLETED', endTime: '2026-07-02T10:00:00Z' }
    renderPage()

    expect(waitingOn()).toBe('')
    expect(screen.queryByText('Currently at')).toBeNull()
    expect(fetchInstanceTasks).not.toHaveBeenCalled()
  })
})
