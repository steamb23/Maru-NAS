// 트리맵과 원형 그래프. 배치는 layout.ts(d3-hierarchy)가 계산하고 여기서는 그리기와 입력만 한다. 같은 값은 왼쪽 트리
// 표에도 있으므로 색이나 넓이만으로 뜻을 전하지 않는다.
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { DiskUsageNode } from '../../api/types.gen'
import { useLanguage } from '../../i18n'
import { formatBytes, formatPercent } from '../common/format'
import { arcsOf, tilesOf } from './layout'
import { nodeKey, shareOf } from './model'

interface ChartProps {
  root: DiskUsageNode
  rootName: string
  selected: string | null
  onSelect: (path: string) => void
  // onEnter는 폴더로 들어간다(두 번 누르기).
  onEnter?: (path: string) => void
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

export function Treemap({ root, selected, onSelect, onEnter }: ChartProps) {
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
            onDoubleClick={() => path && x.node.type === 'dir' && onEnter?.(path)}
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
// LEGEND는 범례에 보이는 맨 위 폴더 수다.
const LEGEND = 8

export function Ring({ root, rootName, selected, onSelect, onEnter }: ChartProps) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const name = useNodeName()
  const arcs = useMemo(() => arcsOf(root, RING_SIZE), [root])
  const [hover, setHover] = useState<string | null>(null)
  const shown = arcs.find((a) => a.key === hover) ?? arcs.find((a) => a.node.path && a.node.path === selected)
  const top = arcs.filter((a) => a.depth === 1)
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
                className={`du-arc du-k${a.hue} d${a.depth}${path && path === selected ? ' sel' : ''}`}
                role={path ? 'button' : 'img'}
                aria-label={label}
                tabIndex={path && a.depth === 1 ? 0 : -1}
                onPointerEnter={() => setHover(a.key)}
                onFocus={() => setHover(a.key)}
                onBlur={() => setHover(null)}
                onClick={() => path && onSelect(path)}
                onDoubleClick={() => path && a.node.type === 'dir' && onEnter?.(path)}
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
          <b className="du-ell">{shown ? name(shown.node) : rootName}</b>
          <span className="du-num">{formatBytes(shown?.node.size ?? root.size, lang)}</span>
          {shown && (
            <span className="du-sub">
              {t('diskUsage.chart.share', { name: rootName, percent: formatPercent(shareOf(shown.node.size, root.size), lang, 0) })}
            </span>
          )}
        </div>
      </div>
      <ul className="du-ring-legend">
        {top.slice(0, LEGEND).map((a) => (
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
