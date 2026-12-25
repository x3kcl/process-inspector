// P-17 (#856): the route tree as a function, so tests can render it in a memory router.
// main.tsx supplies the real shell, home and lazy pages.
import type { ReactNode } from 'react'
import type { RouteObject } from 'react-router'
import { ChunkErrorBoundary } from './ChunkErrorBoundary'
import { NotFoundPage } from './NotFoundPage'

export interface AppRouteParts {
  /** The layout route element (Shell): topbar + the routed page in its Outlet. */
  shell: ReactNode
  /** The index route element. */
  home: ReactNode
  /** Every other child route of the shell; each lazy page brings its own errorElement (#265). */
  pages: RouteObject[]
}

export function appRoutes({ shell, home, pages }: AppRouteParts): RouteObject[] {
  // ChunkErrorBoundary also renders non-chunk errors as the app's error panel with Reload.
  const errorElement = <ChunkErrorBoundary />
  return [
    {
      path: '/',
      element: shell,
      // Last resort: an error in the shell itself (or a child without its own boundary)
      // replaces the whole screen with the app's panel, never react-router's default one.
      errorElement,
      children: [
        // The eager index route had no boundary: its render error now stays inside the shell.
        { index: true, element: home, errorElement },
        ...pages,
        // Unknown URL: a page inside the shell instead of a bare 404 error screen.
        { path: '*', element: <NotFoundPage /> },
      ],
    },
  ]
}
