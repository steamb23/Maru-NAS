// 결과를 처음 받는 동안 자리를 채우는 스켈레톤. 받은 값이 있으면(다른 조건으로 다시 받을 때) 쓰지 않고 그 값을 흐리게
// 남긴다. 화면 읽기 프로그램에는 숨기고, 받는 중이라는 것은 바깥 요소의 aria-busy가 알린다.
import type { CSSProperties } from 'react'
import { Cell, type Column } from '../common/DataTable'
import type { Chart } from './chartStore'

// widthOf는 i번째 줄의 너비(%)다. 줄마다 달라 보이되 다시 그려도 같다.
const widthOf = (i: number, from: number, range: number) => `${from + ((i * 37) % range)}%`

// Skel은 글자 한 줄이나 아이콘 자리다. 글줄 안에 두면 줄 높이는 실제 글자와 같다.
export function Skel({ width, height, className }: Pick<CSSProperties, 'width' | 'height'> & { className?: string }) {
  return <span className={className ? `du-skel ${className}` : 'du-skel'} style={{ width, height }} aria-hidden="true" />
}

interface RowsProps {
  columns: readonly Column[]
  count: number
  // icon이면 이름 앞에 아이콘 자리를 둔다.
  icon?: boolean
  // twoLine이면 이름 칸이 두 줄이다.
  twoLine?: boolean
  // indent는 이름 칸의 들여쓰기(px)다.
  indent?: number
}

// SkeletonRows는 표의 줄이다. 실제 줄과 같은 칸(Cell)을 쓰므로 숨긴 열과 정렬이 그대로 맞는다.
export function SkeletonRows({ columns, count, icon = false, twoLine = false, indent }: RowsProps) {
  const cell = (c: Column, i: number) => {
    if (c.flex) {
      const name = <Skel width={widthOf(i, 35, 40)} />
      return (
        <div className="du-cell" style={indent === undefined ? undefined : { paddingLeft: indent }}>
          {icon && <Skel className="icon" />}
          <div className="du-skel-name">
            {twoLine ? (
              <>
                <div>{name}</div>
                <div className="du-sub">
                  <Skel width={widthOf(i + 3, 20, 35)} />
                </div>
              </>
            ) : (
              name
            )}
          </div>
        </div>
      )
    }
    // 너비가 정해진 칸은 고르기 상자나 단추다.
    if (c.fixed) return c.header ? <Skel className="icon" /> : <span className="du-icobtn"><Skel className="icon" /></span>
    return <Skel width={c.align === 'end' ? widthOf(i, 55, 35) : '90%'} />
  }
  return Array.from({ length: count }, (_, i) => (
    <tr key={`\nskeleton${i}`} className="du-skel-off" aria-hidden="true">
      {columns.map((c) => (
        <Cell key={c.id} col={c.id}>
          {cell(c, i)}
        </Cell>
      ))}
    </tr>
  ))
}

const LEGEND = 5

// ChartSkeleton은 시각화 칸의 자리다(트리맵은 칸들, 원형은 고리와 범례).
export function ChartSkeleton({ chart }: { chart: Exclude<Chart, 'off'> }) {
  if (chart === 'treemap') {
    return (
      <div className="du-map du-skel-map" aria-hidden="true">
        {['a', 'b', 'c', 'd', 'e'].map((x) => (
          <Skel key={x} />
        ))}
      </div>
    )
  }
  return (
    <div className="du-ring" aria-hidden="true">
      <div className="du-ring-chart">
        <Skel className="ring" />
      </div>
      <ul className="du-ring-legend">
        {Array.from({ length: LEGEND }, (_, i) => (
          <li key={i}>
            <span className="du-skel-name">
              <Skel width={widthOf(i, 50, 40)} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
