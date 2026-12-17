// 결과 보기들이 함께 받는 값(ResultPage가 만든다).
import type { ParseKeys } from 'i18next'
import type { ReactNode } from 'react'
import type { DiskUsageRecord } from '../../api/types.gen'
import type { OpItem } from './fileOps'
import type { DiskOps } from './useDiskOps'

// FilesPreset은 큰 파일 보기를 열 때의 조건이다(다른 보기의 "큰 파일 보기").
export interface FilesPreset {
  dir?: string
  kind?: string
  uid?: number
  ownerName?: string
}

export interface ViewProps {
  record: DiskUsageRecord
  // resultKey는 결과의 내용이 바뀌면 달라진다(다시 스캔, 결과 보정).
  resultKey: string
  // base는 증가량을 비교할 기록이다. 없으면 증가량을 보이지 않는다.
  base: DiskUsageRecord | null
  // top과 topName은 보는 대상의 경로와 이름이다.
  top: string
  topName: string
  // wholeName은 기록 전체(record.target)의 이름이다. 디스크의 기록으로 공유 폴더를 볼 때는 topName과 다르다. 종류·기간·
  // 소유자·증가량은 폴더별로 나눠 두지 않으므로 늘 기록 전체를 보인다.
  wholeName: string
  // dir은 폴더 보기에서 들어간 폴더다.
  dir: string
  onDir: (dir: string) => void
  admin: boolean
  ops: DiskOps
  // fixedBlock은 고른 항목과 상관없이 파일을 다룰 수 없는 이유다(시스템 디스크, 이전 기록).
  fixedBlock: ParseKeys | null
  canRescan: boolean
  // rescanning은 지금 다시 스캔하는 폴더다.
  rescanning: string | null
  rescan: (dir: string) => void
  onShowFiles: (preset: FilesPreset) => void
  onOpenFiles: (item: OpItem) => void
  // idle은 아래 막대에 고른 것이 없을 때의 요약이다.
  idle: ReactNode
}
