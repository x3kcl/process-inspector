import { Link } from 'react-router'
import { VIEW_PATHS, type ViewPage } from './model'
import { PublishToTeamButton } from './PublishToTeamButton'
import { useSavedViews } from './useViewStores'

/**
 * The caller's own views of one page. Each chip replays the view's URL and carries "Publish to
 * team…" (greyed, never hidden, below OPERATOR) and its delete button.
 */
export function UserViewChips({ page }: { page: ViewPage }) {
  const { views, remove } = useSavedViews(page)
  if (views.length === 0) return null
  return (
    <div className="view-chips">
      {views.map((view) => (
        <span key={view.id} className="view-chip user-view">
          <Link to={`${VIEW_PATHS[page]}?${view.search ?? ''}`}>{view.name}</Link>
          {view.search !== undefined && view.name !== undefined && (
            <PublishToTeamButton name={view.name} search={view.search} page={page} />
          )}
          <button
            type="button"
            aria-label={`delete view ${view.name ?? ''}`}
            title="delete this view"
            onClick={() => {
              if (view.id !== undefined) remove(view.id)
            }}
          >
            ✕
          </button>
        </span>
      ))}
    </div>
  )
}
