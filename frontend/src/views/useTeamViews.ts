// Team (shared) views (v2, SHARED-VIEWS.md, R-SEM-24/R-SAFE-16): the curated canon an
// operator/admin publishes for the whole team (or a tenant/engine scope). Unlike the per-user
// saved views, these are governed server-side — publish/unpublish gate on covers()/author-or-ADMIN
// and are audited. The frontend only lists what the caller may SEE (an overlaps() DECLUTTER filter,
// not a security boundary) and offers the deliberate publish/unpublish acts; every rule is the BFF's.
import { useCallback } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { TeamViewDto } from '../api/model'
import { fetchTeamViews, publishTeamView, unpublishTeamView } from '../api/queries'
import { isOnPage, normalizeSearch, type ViewPage } from './model'

const TEAM_VIEWS_KEY = ['teamViews'] as const

export interface PublishInput {
  name: string
  search: string
  description?: string
  runbookUrl?: string
}

export interface TeamViewsApi {
  views: TeamViewDto[]
  publish: (input: PublishInput) => Promise<TeamViewDto>
  /** Reason ≥10 required for every caller (W2 #3, R-SAFE-16 — a moderation verb). */
  unpublish: (id: number, reason: string) => Promise<void>
}

export function useTeamViews(page: ViewPage = 'search'): TeamViewsApi {
  const queryClient = useQueryClient()
  const { data } = useQuery({ queryKey: TEAM_VIEWS_KEY, queryFn: fetchTeamViews })
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: TEAM_VIEWS_KEY })

  const publishMutation = useMutation({
    mutationFn: (input: PublishInput) =>
      publishTeamView({
        name: input.name.trim(),
        page,
        search: normalizeSearch(input.search),
        description: input.description,
        runbookUrl: input.runbookUrl,
      }),
    onSuccess: invalidate,
  })
  const unpublishMutation = useMutation({
    mutationFn: (vars: { id: number; reason: string }) => unpublishTeamView(vars.id, vars.reason),
    onSuccess: invalidate,
  })

  // mutateAsync so the caller can await + surface the server's 403/400/409 inline (governed rails).
  const publish = useCallback(
    (input: PublishInput) => publishMutation.mutateAsync(input),
    [publishMutation],
  )
  const unpublish = useCallback(
    (id: number, reason: string) => unpublishMutation.mutateAsync({ id, reason }),
    [unpublishMutation],
  )

  // Array.isArray, not just `?? []`: TeamViewsGroup renders on every Stage-0 landing, so a
  // malformed (non-array, non-nullish) response here would otherwise crash the whole app via
  // the default router error boundary — not just this one widget.
  return {
    views: Array.isArray(data) ? data.filter((view) => isOnPage(view, page)) : [],
    publish,
    unpublish,
  }
}
