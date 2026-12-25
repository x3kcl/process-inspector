// Per-row job verbs of the Jobs page (#922). Stub of the RED commit: renders nothing yet.
import type { ReactNode } from 'react'
import type { components } from '../api/schema'

export interface JobRowActionsProps {
  row: components['schemas']['JobRow']
  /** The lane the page shows, as in its URL: executable, timer, suspended, deadletter, history. */
  lane: string
}

export const JobRowActions: (props: JobRowActionsProps) => ReactNode = () => null
