// @vitest-environment jsdom
// P-30a (#865): the shared list table. Pins the accessible name, the header order, the
// client sort (aria-sort, numbers numeric, empty values last, stable ties), the empty row,
// the controlled mode and the sort <-> URL text codec. The sticky header is CSS only and
// vitest stubs CSS imports, so it is not pinned here.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DataTable, formatSort, parseSort, type Column, type SortState } from './DataTable'

interface Row {
  id: string
  name: string | null
  size: number | undefined
}

const ROWS: Row[] = [
  { id: 'r1', name: 'beta', size: 10 },
  { id: 'r2', name: null, size: 9 },
  { id: 'r3', name: 'alpha', size: undefined },
  { id: 'r4', name: 'beta', size: 100 },
]

const COLUMNS: Column<Row>[] = [
  { id: 'name', header: 'Name', cell: (row) => row.name ?? '—', sortValue: (row) => row.name },
  {
    id: 'size',
    header: 'Size',
    cell: (row) => row.size ?? '—',
    sortValue: (row) => row.size,
    align: 'right',
  },
  { id: 'open', header: 'Open', cell: (row) => <a href={`/x/${row.id}`}>open {row.id}</a> },
]

afterEach(cleanup)

function table(props: Partial<Parameters<typeof DataTable<Row>>[0]> = {}) {
  return render(
    <DataTable
      caption="Things"
      columns={COLUMNS}
      rows={ROWS}
      rowKey={(row) => row.id}
      empty="No things match."
      {...props}
    />,
  )
}

/** The row ids in body order, read from the link in the last column. */
function order(): string[] {
  return within(screen.getAllByRole('rowgroup')[1])
    .getAllByRole('link')
    .map((link) => link.textContent.replace('open ', ''))
}

function header(name: string): HTMLElement {
  return screen.getByRole('columnheader', { name })
}

describe('DataTable', () => {
  it('is a table named by its caption, with the headers in column order', () => {
    table()
    expect(screen.getByRole('table', { name: 'Things' })).toBeTruthy()
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent)).toEqual([
      'Name',
      'Size',
      'Open',
    ])
    expect(order()).toEqual(['r1', 'r2', 'r3', 'r4'])
  })

  it('offers a sort button and aria-sort only on a column with sortValue', () => {
    table()
    expect(within(header('Name')).getByRole('button', { name: 'Name' })).toBeTruthy()
    expect(header('Name').getAttribute('aria-sort')).toBe('none')
    expect(within(header('Open')).queryByRole('button')).toBeNull()
    expect(header('Open').hasAttribute('aria-sort')).toBe(false)
  })

  it('cycles none, ascending, descending, none on click; empty values stay last, ties keep input order', () => {
    table()
    const button = screen.getByRole('button', { name: 'Name' })
    fireEvent.click(button)
    expect(header('Name').getAttribute('aria-sort')).toBe('ascending')
    expect(order()).toEqual(['r3', 'r1', 'r4', 'r2'])
    fireEvent.click(button)
    expect(header('Name').getAttribute('aria-sort')).toBe('descending')
    expect(order()).toEqual(['r1', 'r4', 'r3', 'r2'])
    fireEvent.click(button)
    expect(header('Name').getAttribute('aria-sort')).toBe('none')
    expect(order()).toEqual(['r1', 'r2', 'r3', 'r4'])
  })

  it('sorts numbers by value, not as text, and undefined last in both directions', () => {
    table()
    const button = screen.getByRole('button', { name: 'Size' })
    fireEvent.click(button)
    expect(order()).toEqual(['r2', 'r1', 'r4', 'r3'])
    fireEvent.click(button)
    expect(order()).toEqual(['r4', 'r1', 'r2', 'r3'])
  })

  it('marks one header only: sorting another column resets the first to none', () => {
    table()
    fireEvent.click(screen.getByRole('button', { name: 'Name' }))
    fireEvent.click(screen.getByRole('button', { name: 'Size' }))
    expect(header('Name').getAttribute('aria-sort')).toBe('none')
    expect(header('Size').getAttribute('aria-sort')).toBe('ascending')
  })

  it('starts from initialSort when uncontrolled', () => {
    table({ initialSort: { by: 'size', dir: 'desc' } })
    expect(header('Size').getAttribute('aria-sort')).toBe('descending')
    expect(order()).toEqual(['r4', 'r1', 'r2', 'r3'])
  })

  it('renders one full-width row with the empty text when there are no rows', () => {
    table({ rows: [] })
    const body = screen.getAllByRole('rowgroup')[1]
    const rows = within(body).getAllByRole('row')
    expect(rows).toHaveLength(1)
    const cell = within(rows[0]).getByRole('cell')
    expect(cell.textContent).toBe('No things match.')
    expect(cell.getAttribute('colspan')).toBe('3')
  })

  it('controlled: the sort prop drives the order and a click only reports the next state', () => {
    const onSortChange = vi.fn<(sort: SortState | null) => void>()
    const view = table({ sort: { by: 'name', dir: 'asc' }, onSortChange })
    expect(order()).toEqual(['r3', 'r1', 'r4', 'r2'])
    fireEvent.click(screen.getByRole('button', { name: 'Name' }))
    expect(onSortChange).toHaveBeenCalledTimes(1)
    expect(onSortChange).toHaveBeenCalledWith({ by: 'name', dir: 'desc' })
    expect(order()).toEqual(['r3', 'r1', 'r4', 'r2'])
    expect(header('Name').getAttribute('aria-sort')).toBe('ascending')
    fireEvent.click(screen.getByRole('button', { name: 'Size' }))
    expect(onSortChange).toHaveBeenLastCalledWith({ by: 'size', dir: 'asc' })
    view.rerender(
      <DataTable
        caption="Things"
        columns={COLUMNS}
        rows={ROWS}
        rowKey={(row) => row.id}
        empty="No things match."
        sort={{ by: 'name', dir: 'desc' }}
        onSortChange={onSortChange}
      />,
    )
    expect(order()).toEqual(['r1', 'r4', 'r3', 'r2'])
    fireEvent.click(screen.getByRole('button', { name: 'Name' }))
    expect(onSortChange).toHaveBeenLastCalledWith(null)
  })

  it('controlled: null or an unknown or unsortable column leaves the input order', () => {
    const view = table({ sort: null })
    expect(order()).toEqual(['r1', 'r2', 'r3', 'r4'])
    for (const by of ['nope', 'open']) {
      view.rerender(
        <DataTable
          caption="Things"
          columns={COLUMNS}
          rows={ROWS}
          rowKey={(row) => row.id}
          empty="No things match."
          sort={{ by, dir: 'desc' }}
        />,
      )
      expect(order()).toEqual(['r1', 'r2', 'r3', 'r4'])
      expect(header('Name').getAttribute('aria-sort')).toBe('none')
    }
  })

  it('adds className to the base classes and marks a right-aligned column', () => {
    table({ className: 'extra' })
    expect(screen.getByRole('table').className).toBe('data-table catalog-table extra')
    expect(header('Size').className).toContain('data-table-right')
    expect(header('Name').className).not.toContain('data-table-right')
  })
})

describe('parseSort / formatSort', () => {
  it('round-trips a sort state through its URL text', () => {
    expect(parseSort('name:desc')).toEqual({ by: 'name', dir: 'desc' })
    expect(parseSort('size:asc')).toEqual({ by: 'size', dir: 'asc' })
    expect(formatSort({ by: 'name', dir: 'desc' })).toBe('name:desc')
    expect(parseSort(formatSort({ by: 'a:b', dir: 'asc' }))).toEqual({ by: 'a:b', dir: 'asc' })
    expect(formatSort(null)).toBe('')
  })

  it('reads garbage as no sort', () => {
    for (const text of ['', 'name', 'name:', ':asc', 'name:up', 'name:DESC']) {
      expect(parseSort(text), text).toBeNull()
    }
  })
})
