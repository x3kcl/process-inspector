/** One definition key a typed fragment may mean, with the definition's display name. */
export interface DefinitionKeyOption {
  key: string
  name?: string
}

/** The most options a pick list shows; the rest is named as "first N of M". */
export const MAX_DEFINITION_OPTIONS = 5

type Match = (
  input: string,
  definitions: readonly { key?: string; name?: string; kind?: string }[],
) => DefinitionKeyOption[]

export const matchDefinitionKeys: Match = () => {
  throw new Error('not implemented (#871)')
}
