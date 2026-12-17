// 보안 강화 모드가 막은 창의 확인 화면. 창 내용 대신 안내와 확인 단추를 보이고, 확인 대화상자(stepUpDialog.tsx)를
// 마치면 onVerified로 알린다. 파일 탐색기, 미리보기, 웹 터미널이 함께 쓴다. 자리(높이)는 부모가 정한다.
import type { ParseKeys } from 'i18next'
import { useTranslation } from 'react-i18next'
import type { RequiredLevel } from '../api/client'
import { IconImage } from '../icons/IconImage'
import { useDialogs } from '../shell/dialogPresets'
import type { SecurityTarget } from './messages'
import { requestStepUp } from './stepUpDialog'

interface Props {
  messageKey: ParseKeys
  target: SecurityTarget
  // level은 거쳐야 하는 단계다(security_required의 required). 없으면 target의 정책을 따른다.
  level?: RequiredLevel
  onVerified: () => void
}

export function SecurityGate({ messageKey, target, level, onVerified }: Props) {
  const { t } = useTranslation()
  const dialogs = useDialogs()
  const verify = async () => {
    if (await requestStepUp(dialogs.scope, { level, target })) onVerified()
  }
  return (
    <div className="security-gate">
      <IconImage name="security-high-symbolic" size={40} />
      <p role="status">{t(messageKey)}</p>
      <button type="button" className="addon-button primary" onClick={() => void verify()}>
        {t('security.gate.verify')}
      </button>
    </div>
  )
}
