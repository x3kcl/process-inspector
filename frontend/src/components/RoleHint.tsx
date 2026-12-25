// P-18 (#859): one place for the "which role does this need, which one do you have" hint —
// the sentence, and the note that shows it (the existing gate-toned ActionHint, no new variant).
import { ActionHint } from './ActionHint'

/** `Requires {FLOOR} — you are {ROLE}`; a missing role reads "unknown". */
export function requiresRoleText(floor: string, role: string | null | undefined): string {
  return `Requires ${floor} — you are ${role != null && role !== '' ? role : 'unknown'}`
}

interface Props {
  /** Point the gated control's aria-describedby at this id. */
  id?: string
  floor: string
  role: string | null | undefined
}

export function RoleHint({ id, floor, role }: Props) {
  return <ActionHint id={id} text={requiresRoleText(floor, role)} />
}
