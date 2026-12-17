// 스캔 방식 고르기 대화상자의 내용(전체 스캔, 내 권한으로 스캔).
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { IconImage } from '../../icons/IconImage'
import { MODE_ICONS, MODE_KEYS, type Mode } from './model'

const HINTS = { full: 'diskUsage.mode.fullHint', own: 'diskUsage.mode.ownHint' } as const

export function ModeBody({ modes, initial, onDone, onCancel }: { modes: readonly Mode[]; initial: Mode; onDone: (m: Mode) => void; onCancel: () => void }) {
  const { t } = useTranslation()
  const [mode, setMode] = useState(initial)
  const name = useId()
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        onDone(mode)
      }}
    >
      <div className="du-dialog" role="radiogroup" aria-label={t('diskUsage.mode.label')}>
        {modes.map((m) => (
          <label key={m} className={m === mode ? 'du-choice sel' : 'du-choice'}>
            <input type="radio" name={name} checked={m === mode} onChange={() => setMode(m)} />
            <IconImage name={MODE_ICONS[m]} size={16} />
            <span>
              <b>{t(MODE_KEYS[m])}</b>
              <span className="du-sub">{t(HINTS[m])}</span>
            </span>
          </label>
        ))}
        {mode === 'full' && <p className="du-sub">{t('diskUsage.mode.fullNote')}</p>}
      </div>
      <div className="modal-buttons">
        <button type="button" className="addon-button" onClick={onCancel}>
          {t('dialog.cancel')}
        </button>
        <button type="submit" className="addon-button primary">
          {t('diskUsage.scan.start')}
        </button>
      </div>
    </form>
  )
}
