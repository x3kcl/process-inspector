// P-16 (#854). Stub — the RED commit only fixes the signature.
import type { InstanceStatus } from '../api/model'

export function retryNarrowing(_statuses: readonly string[] | undefined): InstanceStatus[] | null {
  throw new Error('not implemented')
}
