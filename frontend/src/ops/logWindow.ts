// The Ops log time window (#909): the filters and the URL hold UTC ISO instants; the form shows
// them as a local date + time pair (house ruling #118: never datetime-local).
export interface WindowParts {
  date: string
  time: string
}

export interface WindowErrors {
  since?: string
  until?: string
}

const stub = (): never => {
  throw new Error('not implemented')
}

export const quickRangeIso: (hours: number, nowMs: number) => string = stub
export const isoToParts: (value: string) => WindowParts = stub
export const partsToIso: (parts: WindowParts) => string = stub
export const validateWindow: (since: string, until: string) => WindowErrors = stub
