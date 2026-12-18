// 트리맵과 원형 그래프. 배치는 layout.ts(d3-hierarchy)가 계산하고 여기서는 그리기와 입력만 한다. 같은 값은 왼쪽 트리
// 표에도 있으므로 색이나 넓이만으로 뜻을 전하지 않는다.
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { DiskUsageNode } from '../../api/types.gen'
import { useLanguage } from '../../i18n'
import { formatBytes } from '../common/format'
import { type Arc, arcsOf, tilesOf } from './layout'
import { nodeKey, percentText, shareOf } from './model'

interface ChartProps {
  root: DiskUsageNode
  rootName: string
  selected: string | null
  onSelect: (path: string) => void
  // onEnter는 폴더로 들어간다(두 번 누르기).
  onEnter?: (path: string) => void
  // onOpen은 파일을 연다(두 번 누르기).
  onOpen?: (path: string, name: string) => void
}

// openNode는 두 번 누른 항목을 연다: 폴더는 들어가고 파일은 연다. 묶음은 하지 않는다.
function openNode(node: DiskUsageNode, { onEnter, onOpen }: Pick<ChartProps, 'onEnter' | 'onOpen'>) {
  if (!node.path) return
  if (node.type === 'dir') onEnter?.(node.path)
  else if (node.type === 'file') onOpen?.(node.path, node.name)
}

// useSize는 요소의 안쪽 크기를 잰다.
function useSize() {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return { ref, size }
}

// useNodeName은 항목의 이름이다. 이름 없는 묶음은 화면 문구로 보인다.
function useNodeName() {
  const { t } = useTranslation()
  return (n: DiskUsageNode) => {
    const key = nodeKey(n)
    return key ? t(key) : n.name
  }
}

// 칸에 이름과 크기를 쓸 수 있는 최소 크기
const NAME_WIDTH = 40
const NAME_HEIGHT = 24
const SIZE_HEIGHT = 40

export function Treemap({ root, selected, onSelect, onEnter, onOpen }: ChartProps) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const name = useNodeName()
  const { ref, size } = useSize()
  const tiles = useMemo(() => tilesOf(root, size.width, size.height), [root, size])
  return (
    <div ref={ref} className="du-map" role="group" aria-label={t('diskUsage.chart.treemap')}>
      {tiles.map((x) => {
        const label = `${name(x.node)} · ${formatBytes(x.node.size, lang)}`
        const path = x.node.path
        const named = x.width >= NAME_WIDTH && x.height >= NAME_HEIGHT
        return (
          <button
            key={x.key}
            type="button"
            tabIndex={x.key.lastIndexOf('/') === 0 ? 0 : -1}
            className={`du-tile du-k${x.hue}${x.group ? ' group' : ''}${path && path === selected ? ' sel' : ''}`}
            style={{ left: x.x, top: x.y, width: x.width, height: x.height }}
            title={label}
            aria-label={label}
            aria-pressed={path ? path === selected : undefined}
            disabled={!path}
            onClick={() => path && onSelect(path)}
            onDoubleClick={() => openNode(x.node, { onEnter, onOpen })}
          >
            {named && <b>{name(x.node)}</b>}
            {named && (x.group || x.height >= SIZE_HEIGHT) && <span>{formatBytes(x.node.size, lang)}</span>}
          </button>
        )
      })}
    </div>
  )
}

const RING_SIZE = 340
// LEGEND는 범례에 보이는 맨 위 항목 수다. 나머지는 클 수 있어 이 수와 관계없이 보인다.
const LEGEND = 8

export function Ring({ root, rootName, selected, onSelect, onEnter, onOpen }: ChartProps) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const name = useNodeName()
  const arcs = useMemo(() => arcsOf(root, RING_SIZE), [root])
  const [hover, setHover] = useState<string | null>(null)
  // 고른 항목이 나머지에 묶였으면 묶음의 테두리를 켜고 가운데에는 그 항목을 보인다.
  const within = (a: Arc) => (selected ? (a.node.path === selected ? a.node : a.folded?.find((n) => n.path === selected)) : undefined)
  const picked = arcs.find(within)
  const shown = arcs.find((a) => a.key === hover)?.node ?? (picked && within(picked))
  const top = arcs.filter((a) => a.depth === 1)
  const legend = [...top.filter((a) => a.node.type !== 'rest').slice(0, LEGEND), ...top.filter((a) => a.node.type === 'rest')]
  return (
    <div className="du-ring">
      <div className="du-ring-chart" onPointerLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`} role="group" aria-label={t('diskUsage.chart.ring')}>
          {arcs.map((a) => {
            const label = `${name(a.node)} · ${formatBytes(a.node.size, lang)}`
            const path = a.node.path
            return (
              <path
                key={a.key}
                d={a.d}
                className={`du-arc du-k${a.hue} d${a.depth}${a === picked ? ' sel' : ''}`}
                role={path ? 'button' : 'img'}
                aria-label={label}
                tabIndex={path && a.depth === 1 ? 0 : -1}
                onPointerEnter={() => setHover(a.key)}
                onFocus={() => setHover(a.key)}
                onBlur={() => setHover(null)}
                onClick={() => path && onSelect(path)}
                onDoubleClick={() => openNode(a.node, { onEnter, onOpen })}
                onKeyDown={(e) => {
                  if (!path || (e.key !== 'Enter' && e.key !== ' ')) return
                  e.preventDefault()
                  onSelect(path)
                }}
              />
            )
          })}
        </svg>
        <div className="du-ring-center" aria-hidden="true">
          <b className="du-ell">{shown ? name(shown) : rootName}</b>
          <span className="du-num">{formatBytes(shown?.size ?? root.size, lang)}</span>
          {shown && (
            <span className="du-sub">
              {t('diskUsage.chart.share', { name: rootName, percent: percentText(shareOf(shown.size, root.size), lang) })}
            </span>
          )}
        </div>
      </div>
      <ul className="du-ring-legend">
        {legend.map((a) => (
          <li key={a.key} className={`du-k${a.hue}`}>
            <i className="du-sw" aria-hidden="true" />
            <span className="du-ell">{name(a.node)}</span>
            <span className="du-num du-mut">{formatBytes(a.node.size, lang)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
