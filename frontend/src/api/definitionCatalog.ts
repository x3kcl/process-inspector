import { queryOptions, useQuery } from '@tanstack/react-query'
import { api, ApiError } from './client'
import type { components } from './schema'

export type DefinitionCatalog = components['schemas']['DefinitionCatalogResponse']

/**
 * The latest version of every definition the user can read (GET /api/definitions?latestOnly=true),
 * shared by the omnibox and the search rail to match a typed fragment on the client (#871). One
 * read, kept for 60 s — never one per keystroke.
 */
export const definitionCatalogQuery = queryOptions({
  queryKey: ['definition-catalog', 'latest'],
  queryFn: async (): Promise<DefinitionCatalog> => {
    const { data, error, response } = await api.GET('/api/definitions', {
      params: { query: { latestOnly: true } },
    })
    if (data === undefined) throw new ApiError(response.status, error)
    return data
  },
  staleTime: 60_000,
})

export function useDefinitionCatalog(enabled: boolean) {
  return useQuery({ ...definitionCatalogQuery, enabled })
}

/** True when the list is not the whole truth: an engine did not answer or its list was capped. */
export function catalogIncomplete(catalog: DefinitionCatalog | undefined): boolean {
  return Object.values(catalog?.perEngine ?? {}).some(
    (leg) => leg.ok !== true || (leg.total ?? 0) > (leg.fetched ?? 0),
  )
}
