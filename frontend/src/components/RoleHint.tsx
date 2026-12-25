// P-18 (#859): one place for the "which role does this need, which one do you have" hint.
// RED stub: the signatures only.
interface Props {
  id?: string
  floor: string
  role: string | null | undefined
}

export function requiresRoleText(floor: string, role: string | null | undefined): string {
  return floor === role ? '' : ''
}

export function RoleHint({ id }: Props) {
  return id === undefined ? null : null
}
