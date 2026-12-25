// P-48 (#936): where to look when no completed run of this definition version exists to compare
// with. Two searches on the same engine and definition key: completed runs of any version (one
// of them can be pasted as the sibling), and the runs that are still active. Used in the
// why-stuck banner and in the empty Compare pane. Nothing without a definition key.
import { Link } from 'react-router'
import { encodeSearch } from '../../search/urlState'
import './SiblingAlternatives.css'

interface Props {
  engineId: string
  definitionKey: string | undefined
}

export function SiblingAlternatives({ engineId, definitionKey }: Props) {
  if (definitionKey === undefined || definitionKey === '') return null
  const search = (status: 'COMPLETED' | 'ACTIVE') =>
    `/search?${encodeSearch({
      engineIds: [engineId],
      processDefinitionKey: definitionKey,
      statuses: [status],
    }).toString()}`
  return (
    <span className="sibling-alternatives">
      Other runs: <Link to={search('COMPLETED')}>Completed runs of any version</Link>
      {' · '}
      <Link to={search('ACTIVE')}>Active runs of this definition</Link>
    </span>
  )
}
