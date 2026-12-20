import { useEffect, useRef, useState, type ReactElement, type RefObject } from 'react'
import type { LocalePort } from '../../ports.js'
import { Button } from '../../ui/button.js'
import { Dialog } from '../../ui/dialog.js'
import { translate } from '../../ui/translate.js'

export type PresetDialogKind = 'full' | 'workspace'

export interface PresetDialogProps {
  readonly open: boolean
  readonly kind: PresetDialogKind
  readonly busy?: boolean | undefined
  readonly onCancel: () => void
  readonly onConfirm: () => void
  readonly locale?: LocalePort | undefined
  readonly portalTarget?: Element | null | undefined
  readonly returnFocusRef?: RefObject<HTMLElement | null> | undefined
}

/**
 * 本插件预设与完全权限的风险确认框。
 * 必须勾选已知悉风险后才能确认；取消、Escape 与遮罩只关闭对话框，不触发切换。
 * 标题、说明、勾选文案与按钮文案全部来自 confirm.full.* / confirm.workspace.*。
 */
export function PresetDialog({
  open,
  kind,
  busy = false,
  onCancel,
  onConfirm,
  locale,
  portalTarget,
  returnFocusRef,
}: PresetDialogProps): ReactElement {
  const [acknowledged, setAcknowledged] = useState(false)
  const checkboxRef = useRef<HTMLInputElement | null>(null)
  const prefix = kind === 'workspace' ? 'confirm.workspace' : 'confirm.full'

  useEffect(() => {
    setAcknowledged(false)
  }, [open, kind])

  function cancel(): void {
    if (busy) return
    onCancel()
  }

  function confirm(): void {
    if (busy || !acknowledged) return
    onConfirm()
  }

  return (
    <Dialog
      open={open}
      title={translate(locale, `${prefix}.title`)}
      description={translate(locale, `${prefix}.description`)}
      onClose={cancel}
      dismissible={!busy}
      initialFocusRef={checkboxRef}
      returnFocusRef={returnFocusRef}
      portalTarget={portalTarget}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={cancel}>
            {translate(locale, 'confirm.cancel')}
          </Button>
          <Button variant="primary" disabled={busy || !acknowledged} onClick={confirm}>
            {translate(locale, `${prefix}.enable`)}
          </Button>
        </>
      }
    >
      <label className="war-checkbox">
        <input
          ref={checkboxRef}
          type="checkbox"
          checked={acknowledged}
          disabled={busy}
          onChange={(event) => setAcknowledged(event.target.checked)}
        />
        <span>{translate(locale, `${prefix}.acknowledge`)}</span>
      </label>
    </Dialog>
  )
}
