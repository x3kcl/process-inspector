// P-17 (#856): the route tree as a function, so it can be rendered in a memory router by
// tests. Stub — the RED commit keeps today's shape exactly (no catch-all, no error element
// on the root or the index route).
import type { ReactNode } from 'react'
import type { RouteObject } from 'react-router'

export interface AppRouteParts {
  /** The layout route element (Shell): topbar + the routed page in its Outlet. */
  shell: ReactNode
  /** The index route element. */
  home: ReactNode
  /** Every other child route of the shell. */
  pages: RouteObject[]
}

export function appRoutes({ shell, home, pages }: AppRouteParts): RouteObject[] {
  return [{ path: '/', element: shell, children: [{ index: true, element: home }, ...pages] }]
}
