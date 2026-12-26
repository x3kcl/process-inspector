import { Link } from 'react-router'
import { sameSearch } from './model'
import { SYSTEM_VIEWS } from './systemViews'
import { useSavedViews } from './useViewStores'

/**
 * Compact view strip for Stage 1. The chip whose canonical params EXACTLY match the
 * current URL is highlighted — no fuzzy matching (URL primacy: the URL is the state, the
 * chip is just its name). A relative-window system view therefore stops highlighting once
 * the minute it was materialized in has passed: the URL genuinely no longer means
 * "the last hour from now".
 */
export function ViewChips({ currentSearch }: { currentSearch: string }) {
  const { views, remove } = useSavedViews()
  const now = new Date()
  const chips = [
    ...SYSTEM_VIEWS.map((view) => ({
      id: view.id,
      name: view.name,
      note: view.note,
      search: view.search(now),
      viewId: undefined,
    })),
    ...views.map((view) => ({
      id: String(view.id),
      name: view.name ?? '',
      note: undefined,
      search: view.search ?? '',
      viewId: view.id,
    })),
  ]
  return (
    <nav className="view-strip view-chips" aria-label="Views">
      {chips.map((chip) => {
        const active = sameSearch(chip.search, currentSearch)
        const chipClass = active ? 'view-chip active' : 'view-chip'
        const link = (
          <Link
            key={chip.id}
            className={chip.viewId === undefined ? chipClass : undefined}
            aria-current={active ? 'true' : undefined}
            title={chip.note}
            to={`/search?${chip.search}`}
          >
            {chip.name}
          </Link>
        )
        const { viewId } = chip
        if (viewId === undefined) return link
        // The user's own view: removable here too, not only on the home page (#1004).
        return (
          <span key={chip.id} className={`${chipClass} user-view`}>
            {link}
            <button
              type="button"
              aria-label={`delete view ${chip.name}`}
              title="delete this view"
              onClick={() => {
                remove(viewId)
              }}
            >
              ✕
            </button>
          </span>
        )
      })}
    </nav>
  )
}
