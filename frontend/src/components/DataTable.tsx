// Stub for the RED commit of #865; the GREEN commit holds the component.
import type { ReactNode } from 'react'

export interface SortState {
  by: string
  dir: 'asc' | 'desc'
}

export interface Column<Row> {
  id: string
  header: string
  cell: (row: Row) => ReactNode
  sortValue?: (row: Row) => string | number | null | undefined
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

export function parseSort(text: string): SortState | null {
  void text
  throw new Error('not implemented')
}

export function formatSort(sort: SortState | null): string {
  void sort
  throw new Error('not implemented')
}

export function DataTable<Row>(props: DataTableProps<Row>): ReactNode {
  void props
  return null
}
