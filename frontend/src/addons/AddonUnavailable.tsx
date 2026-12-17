import { useTranslation } from 'react-i18next'
import { CopyButton } from '../shell/CopyButton'
import type { UnavailableReason } from './capabilities'

// INSTALL_COMMANDS는 Debian 패키지로 바로 설치할 수 있는 도구의 명령이다. 없는 도구는 이름만 알린다.
const INSTALL_COMMANDS: Readonly<Partial<Record<string, string>>> = { ncdu: 'sudo apt install ncdu' }

interface Props {
  reason: UnavailableReason
  // 플러그인 없음일 때 보여 줄 필요한 플러그인 패키지 이름
  plugins: readonly string[]
  // 도구 없음일 때 보여 줄 필요한 실행 파일 이름(창에서만 보인다)
  tools?: readonly string[]
  // 위젯처럼 좁은 곳에 쓰는 짧은 안내
  compact?: boolean
}

// AddonUnavailable은 애드온·셸 앱을 쓸 수 없을 때 창·위젯 보기 대신 보여 주는 안내다.
export function AddonUnavailable({ reason, plugins, tools = [], compact = false }: Props) {
  const { t } = useTranslation()
  const command = tools.map((x) => INSTALL_COMMANDS[x]).find((x) => x !== undefined)
  let message: string
  if (reason === 'admin_required') message = compact ? t('widgets.adminRequired') : t('addons.adminRequired')
  else if (reason === 'helper_missing') message = t('addons.helperMissing')
  else if (reason === 'backend_unavailable') message = compact ? t('widgets.backendUnavailable') : t('addons.backendUnavailable')
  else if (reason === 'tool_missing') message = compact ? t('widgets.toolMissing') : t('addons.toolMissing')
  else message = compact ? t('widgets.pluginMissing') : t('addons.pluginMissing')
  return (
    <div className={compact ? 'placeholder compact' : 'placeholder'}>
      <div className="addon-unavailable" role="status">
        <p>{message}</p>
        {reason === 'plugin_missing' && plugins.length > 0 && (
          <p className="selectable">{t('addons.requiredPlugins', { plugins: plugins.join(', ') })}</p>
        )}
        {reason === 'helper_missing' && !compact && <p>{t('addons.helperMissingDetail')}</p>}
        {reason === 'backend_unavailable' && !compact && <p>{t('addons.backendUnavailableDetail')}</p>}
        {reason === 'tool_missing' && !compact && tools.length > 0 && (
          <p className="selectable">{t('addons.requiredTools', { tools: tools.join(', ') })}</p>
        )}
        {reason === 'tool_missing' && !compact && command && (
          <>
            <p>{t('addons.installCommand')}</p>
            <div className="addon-command selectable">
              <code>{command}</code>
              <CopyButton text={command} label={t('addons.copyCommand')} />
            </div>
          </>
        )}
        {reason === 'tool_missing' && !compact && !command && <p>{t('addons.toolMissingDetail')}</p>}
      </div>
    </div>
  )
}
