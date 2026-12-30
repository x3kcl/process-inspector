// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { boxesAround, childLinks, collapsedAncestors } from './drilldown'

// Drill-down model: which collapsed sub-process boxes hide a step, and which child instance a
// call activity started.

const shape = (id: string, attrs = '') =>
  `<di:BPMNShape id="s-${id}" bpmnElement="${id}" ${attrs}/>`
const xmlOf = (model: string, shapes: string) =>
  `<?xml version="1.0"?><b:definitions xmlns:b="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:di="http://www.omg.org/spec/BPMN/20100524/DI"><b:process id="p">${model}</b:process><di:BPMNDiagram id="d"><di:BPMNPlane id="pl" bpmnElement="p">${shapes}</di:BPMNPlane></di:BPMNDiagram></b:definitions>`

const NESTED =
  '<b:task id="top"/><b:subProcess id="outer"><b:task id="mid"/>' +
  '<b:transaction id="inner"><b:task id="deep"/></b:transaction></b:subProcess>'

describe('collapsedAncestors', () => {
  it('lists every collapsed box around a step, the nested ones included', () => {
    const xml = xmlOf(
      NESTED,
      shape('top') + shape('outer', 'isExpanded="false"') + shape('inner', 'isExpanded="false"'),
    )
    const ancestors = collapsedAncestors(xml)
    expect(ancestors.get('deep')).toEqual(['outer', 'inner'])
    expect(ancestors.get('mid')).toEqual(['outer'])
    expect(ancestors.get('inner')).toEqual(['outer'])
    expect(ancestors.has('top')).toBe(false)
    expect(ancestors.has('outer')).toBe(false)
  })

  it('leaves an expanded sub-process out, but keeps the collapsed one inside it', () => {
    const xml = xmlOf(
      NESTED,
      shape('outer', 'isExpanded="true"') + shape('inner', 'isExpanded="false"'),
    )
    const ancestors = collapsedAncestors(xml)
    expect(ancestors.get('deep')).toEqual(['inner'])
    expect(ancestors.has('mid')).toBe(false)
  })

  it('reads a missing isExpanded as collapsed, as bpmn-js does', () => {
    expect(collapsedAncestors(xmlOf(NESTED, shape('outer'))).get('mid')).toEqual(['outer'])
  })

  it('is empty for missing or unreadable XML', () => {
    expect(collapsedAncestors(undefined).size).toBe(0)
    expect(collapsedAncestors('<not-closed').size).toBe(0)
  })
})

describe('boxesAround', () => {
  it('names each box once and never the steps themselves', () => {
    const ancestors = new Map([
      ['a', ['outer']],
      ['b', ['outer', 'inner']],
    ])
    expect(boxesAround(['a', 'b', 'top'], ancestors)).toEqual(['outer', 'inner'])
    expect(boxesAround([], ancestors)).toEqual([])
  })
})

describe('childLinks', () => {
  const call = (activityId: string, calledProcessInstanceId?: string) => ({
    activityId,
    activityType: 'callActivity',
    calledProcessInstanceId,
  })

  it('leads to the child instance when the call activity started one', () => {
    const links = childLinks([call('ship', 'c1'), { activityId: 'task' }], 'eng', 'me')
    expect([...links]).toEqual([
      ['ship', { href: '/inspect/eng/c1', label: 'Open child instance c1' }],
    ])
  })

  it('leads to the Hierarchy tab when it started several', () => {
    const links = childLinks(
      [call('ship', 'c1'), call('ship', 'c2'), call('ship', 'c2')],
      'eng',
      'me',
    )
    expect(links.get('ship')).toEqual({
      href: '/inspect/eng/me?tab=hierarchy',
      label: '2 child instances: open the Hierarchy tab',
    })
  })

  it('gives no link to a call activity without a child instance', () => {
    expect(childLinks([call('ship')], 'eng', 'me').size).toBe(0)
  })
})
