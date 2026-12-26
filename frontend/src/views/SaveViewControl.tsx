import { useState } from 'react'
import type { SubmitEvent } from 'react'
import type { ViewPage } from './model'
import { useSavedViews } from './useViewStores'

/**
 * "Save current view" (Stage 1 rail and the Jobs page): names the CURRENT URL search state, nothing else —
 * saving stores the view for the user (PUT /api/views), the search itself is untouched. Hidden while the
 * URL carries no search. Saving under an existing name replaces that view (the button
 * says so before it happens).
 */
export function SaveViewControl({
  search,
  page = 'search',
}: {
  search: string | null
  page?: ViewPage
}) {
  const { views, save } = useSavedViews(page)
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')
  if (search === null || search === '') return null

  if (!naming) {
    return (
      <button
        type="button"
        className="save-view"
        onClick={() => {
          setNaming(true)
        }}
      >
        Save current view…
      </button>
    )
  }

  const trimmed = name.trim()
  const replaces = views.some((view) => view.name === trimmed)
  // React 19 types deprecate FormEvent in favor of SubmitEvent for a form's onSubmit.
  const submit = (event: SubmitEvent) => {
    event.preventDefault()
    if (trimmed === '') return
    save(trimmed, search)
    setNaming(false)
    setName('')
  }
  return (
    <form className="save-view-form" onSubmit={submit}>
      <input
        aria-label="view name"
        placeholder="View name, e.g. My stuck tax orders"
        value={name}
        autoFocus
        onChange={(event) => {
          setName(event.target.value)
        }}
      />
      <button type="submit" disabled={trimmed === ''}>
        {replaces ? 'Replace' : 'Save'}
      </button>
      <button
        type="button"
        onClick={() => {
          setNaming(false)
          setName('')
        }}
      >
        Cancel
      </button>
    </form>
  )
}
