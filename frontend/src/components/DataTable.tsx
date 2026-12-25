// The shared list table (P-30a, #865). One plain <table> for every list page; the AG Grid
// search and audit grids are not built on it.
//
//   <DataTable caption="Deployments" columns={columns} rows={rows}
//              rowKey={(row) => row.id} empty="No deployments match." />
//
// - caption: the accessible name of the table (visually hidden; the page heading is the
//   visible title).
// - Column: { id, header, cell(row), sortValue?(row), align? }. A column with sortValue gets
//   a header <button> and aria-sort; a column without it is not sortable.
// - Sort is client side over the given rows, one column at a time. A click cycles
//   none -> ascending -> descending -> none. Numbers compare by value, strings by
//   localeCompare, null / undefined / '' stay last in both directions, ties keep input order.
// - Uncontrolled: pass nothing, or initialSort. Controlled (sort in the URL): pass
//   sort (SortState | null) and onSortChange; the table then never reorders by itself.
//   parseSort / formatSort turn a SortState into the URL text 'name:desc' and back
//   (garbage -> null, null -> '').
// - No paging and no selection: a page renders those itself, e.g. a checkbox in cell().
// - Styles: DataTable.css (sticky header, sort button). The table keeps the catalog-table
//   class so the compact-density rule in styles.css applies.
import { useState, type ReactNode } from 'react'
import './DataTable.css'

export interface SortState {
  by: string
  dir: 'asc' | 'desc'
}

type SortValue = string | number | null | undefined

export interface Column<Row> {
  id: string
  header: string
  cell: (row: Row) => ReactNode
  sortValue?: (row: Row) => SortValue
  align?: 'left' | 'right'
}

export interface DataTableProps<Row> {
  caption: string
  columns: Column<Row>[]
  rows: Row[]
  rowKey: (row: Row) => string
  empty: string
  sort?: SortState | null
  onSortChange?: (sort: SortState | null) => void
  initialSort?: SortState | null
  className?: string
}

/** 'name:desc' -> { by: 'name', dir: 'desc' }; anything else -> null. */
export function parseSort(text: string): SortState | null {
  const at = text.lastIndexOf(':')
  const by = text.slice(0, at)
  const dir = text.slice(at + 1)
  if (at < 1 || (dir !== 'asc' && dir !== 'desc')) return null
  return { by, dir }
}

export function formatSort(sort: SortState | null): string {
  return sort === null ? '' : `${sort.by}:${sort.dir}`
}

function isBlank(value: SortValue): value is null | undefined | '' {
  return value == null || value === ''
}

function compare(a: SortValue, b: SortValue, dir: 'asc' | 'desc'): number {
  if (isBlank(a) || isBlank(b)) return Number(isBlank(a)) - Number(isBlank(b))
  const order =
    typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b))
  return dir === 'asc' ? order : -order
}

function nextSort(current: SortState | null, by: string): SortState | null {
  if (current?.by !== by) return { by, dir: 'asc' }
  return current.dir === 'asc' ? { by, dir: 'desc' } : null
}

export function DataTable<Row>({
  caption,
  columns,
  rows,
  rowKey,
  empty,
  sort,
  onSortChange,
  initialSort = null,
  className,
}: DataTableProps<Row>) {
  const [ownSort, setOwnSort] = useState<SortState | null>(initialSort)
  const controlled = sort !== undefined
  const active = controlled ? sort : ownSort
  const sortValue = columns.find((column) => column.id === active?.by)?.sortValue
  const sorted =
    active === null || sortValue === undefined
      ? rows
      : [...rows].sort((a, b) => compare(sortValue(a), sortValue(b), active.dir))
  const ariaSort = (column: Column<Row>) => {
    if (active?.by !== column.id) return 'none'
    return active.dir === 'asc' ? 'ascending' : 'descending'
  }
  const cellClass = (column: Column<Row>) =>
    column.align === 'right' ? 'data-table-right' : undefined
  return (
    <table className={['data-table', 'catalog-table', className].filter(Boolean).join(' ')}>
      <caption className="visually-hidden">{caption}</caption>
      <thead>
        <tr>
          {columns.map((column) =>
            column.sortValue === undefined ? (
              <th key={column.id} scope="col" className={cellClass(column)}>
                {column.header}
              </th>
            ) : (
              <th
                key={column.id}
                scope="col"
                className={cellClass(column)}
                aria-sort={ariaSort(column)}
              >
                <button
                  type="button"
                  className="data-table-sort"
                  onClick={() => {
                    const next = nextSort(active, column.id)
                    if (!controlled) setOwnSort(next)
                    onSortChange?.(next)
                  }}
                >
                  {column.header}
                  <span aria-hidden="true" className="data-table-sort-icon" />
                </button>
              </th>
            ),
          )}
        </tr>
      </thead>
      <tbody>
        {sorted.length === 0 ? (
          <tr>
            <td colSpan={columns.length} className="muted">
              {empty}
            </td>
          </tr>
        ) : (
          sorted.map((row) => (
            <tr key={rowKey(row)}>
              {columns.map((column) => (
                <td key={column.id} className={cellClass(column)}>
                  {column.cell(row)}
                </td>
              ))}
            </tr>
          ))
        )}
      </tbody>
    </table>
  )
}
