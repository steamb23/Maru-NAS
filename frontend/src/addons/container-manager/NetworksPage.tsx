// 네트워크 구역 페이지(section.ts). 아직 목록이 없어 불러오는 중으로만 보인다.
import { useTranslation } from 'react-i18next'
import type { SectionPageProps } from './section'

export function NetworksPage(_: SectionPageProps) {
  const { t } = useTranslation()
  return (
    <div className="cmgr-empty" role="status">
      <span className="cmgr-spinner" aria-hidden="true" />
      <p className="cmgr-empty-body">{t('containerManager.networks.loading')}</p>
    </div>
  )
}
