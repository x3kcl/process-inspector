// P-17 (#856): the catch-all route's page. Rendered in the shell's Outlet, so the topbar and
// omnibox stay; the top-level element is a plain div (the shell owns the one <main>).
import { Link, useLocation } from 'react-router'

// There is no themed colour for a plain in-page link (the browser's default blue fails
// contrast on the dark theme); the link token is set here instead of adding a rule to styles.css.
const linkStyle = { color: 'var(--color-link)' }

export function NotFoundPage() {
  const { pathname } = useLocation()
  return (
    <div className="page">
      <h2>Page not found</h2>
      <p>
        Nothing lives at <code>{pathname}</code>. The link may be mistyped or from an older version.
      </p>
      <p>
        <Link to="/" style={linkStyle}>
          Home — failure triage
        </Link>{' '}
        ·{' '}
        <Link to="/search" style={linkStyle}>
          Search instances
        </Link>
      </p>
    </div>
  )
}
