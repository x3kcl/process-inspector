// Stub for the RED commit of #848: the outcome line renders nothing yet.
import type { ReactElement } from 'react'
import type { ActionProblem } from './problem'

export interface ActionOutcome {
  kind: 'failure'
  verb: string
  problem: ActionProblem
}

export type OutcomeScope = 'instance' | 'job'

export function actionOutcomeKey(engineId: string, instanceId: string): string[] {
  return ['action-outcome', engineId, instanceId]
}

export const ActionOutcomeLine: (props: { outcome: ActionOutcome }) => ReactElement | null = () =>
  null

export const InstanceActionOutcome: (props: {
  engineId: string
  instanceId: string
  scope: OutcomeScope
}) => ReactElement | null = () => null
