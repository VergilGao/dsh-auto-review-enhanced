import {
  useEffect,
  useRef,
  useState,
  type ReactElement,
} from 'react'
import type {
  ConversationPort,
  HistoryProjectionPort,
  LocalePort,
  UiPort,
} from '../../ports.js'
import { useClientServices } from '../../services.js'
import { StyleSheet } from '../../ui/style-sheet.js'
import { translate } from '../../ui/translate.js'
import { HistoryDialog } from './history-dialog.js'
import { APPROVALS_STYLE_SHEET } from './styles.js'
import {
  useCurrentSessionId,
  useHistorySnapshot,
  useLocaleRevision,
} from './use-history.js'

export interface ApprovalHistoryButtonProps {
  /** 显式会话 id；省略时跟随 ConversationPort 的当前会话。 */
  readonly sessionId?: string | undefined
  /** 由 PermissionControl trailing 状态或调用方传入；禁用时不打开弹窗。 */
  readonly disabled?: boolean | undefined
  readonly locale?: LocalePort | undefined
  readonly historyProjection?: HistoryProjectionPort | undefined
  readonly conversation?: ConversationPort | undefined
  readonly ui?: UiPort | undefined
  readonly portalTarget?: Element | null | undefined
  readonly className?: string | undefined
}

function HistoryGlyph(): ReactElement {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M8 3.2A4.8 4.8 0 1 1 3.2 8" />
      <path d="M3.2 8H1.6M3.2 8L3.2 5M8 5.1V8.2L10.1 9.4" />
    </svg>
  )
}

/**
 * 权限入口右侧的“审批历史”按钮（可注入 PermissionControl.trailing）：
 * - 通过 HistoryProjectionPort 订阅当前会话记录数并反映在 aria-label 上；
 * - 没有历史投影端口时明确缺省入口，不破坏原生权限控件；
 * - 点击打开就地概览弹窗；弹窗关闭/Escape 后焦点回到本按钮；
 * - 未显式传 sessionId 时跟随 ConversationPort 当前会话变化。
 */
export function ApprovalHistoryButton(props: ApprovalHistoryButtonProps): ReactElement | null {
  const services = useClientServices()
  const locale = props.locale ?? services?.locale
  const historyProjection = props.historyProjection ?? services?.historyProjection
  const conversation = props.conversation ?? services?.conversation
  const ui = props.ui ?? services?.ui
  useLocaleRevision(locale)
  const sessionId = useCurrentSessionId(conversation, props.sessionId)
  const snapshot = useHistorySnapshot(historyProjection, sessionId)
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (sessionId === null || sessionId.length === 0 || props.disabled === true) setOpen(false)
  }, [sessionId, props.disabled])

  if (historyProjection === undefined) return null

  const count =
    snapshot !== undefined && snapshot.available === true && Array.isArray(snapshot.records)
      ? snapshot.records.length
      : 0
  const disabled = props.disabled === true || sessionId === null || sessionId.length === 0
  const t = (key: string, params?: Readonly<Record<string, unknown>>): string =>
    translate(locale, key, params)
  const buttonClass =
    typeof props.className === 'string' && props.className.length > 0
      ? `war-history-trigger ${props.className}`
      : 'war-history-trigger'

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={buttonClass}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t('history.buttonAria', { count })}
        title={t('history.buttonTitle')}
        disabled={disabled}
        onClick={() => {
          if (disabled) return
          setOpen(true)
        }}
      >
        <HistoryGlyph />
        <span className="war-history-trigger-label">{t('history.button')}</span>
        {count > 0 ? (
          <span className="war-history-count" aria-hidden="true">
            {count}
          </span>
        ) : null}
      </button>
      <StyleSheet css={APPROVALS_STYLE_SHEET} />
      {open && sessionId !== null && sessionId.length > 0 ? (
        <HistoryDialog
          open
          sessionId={sessionId}
          onClose={() => setOpen(false)}
          locale={locale}
          historyProjection={historyProjection}
          conversation={conversation}
          ui={ui}
          portalTarget={props.portalTarget}
          returnFocusRef={buttonRef}
        />
      ) : null}
    </>
  )
}
