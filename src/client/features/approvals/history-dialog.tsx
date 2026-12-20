import { useEffect, useRef, useState, type ReactElement, type RefObject } from 'react'
import type {
  ConversationPort,
  HistoryProjectionPort,
  LocalePort,
  UiPort,
} from '../../ports.js'
import { useClientServices } from '../../services.js'
import { Button } from '../../ui/button.js'
import { Dialog } from '../../ui/dialog.js'
import { StyleSheet } from '../../ui/style-sheet.js'
import { translate } from '../../ui/translate.js'
import { CompactRecordDetail, HistoryRecordCard } from './record-detail.js'
import { APPROVALS_STYLE_SHEET } from './styles.js'
import { useHistorySnapshot, useLocaleRevision } from './use-history.js'

export interface HistoryDialogProps {
  readonly open: boolean
  readonly sessionId: string
  readonly onClose: () => void
  readonly locale?: LocalePort | undefined
  readonly historyProjection?: HistoryProjectionPort | undefined
  readonly conversation?: ConversationPort | undefined
  readonly ui?: UiPort | undefined
  readonly portalTarget?: Element | null | undefined
  readonly returnFocusRef?: RefObject<HTMLElement | null> | undefined
}

/**
 * 审批历史概览弹窗：
 * - 列表展示当前会话记录卡；点击/Enter/Space 进入紧凑详情，可返回或“查看完整记录”；
 * - “查看完整记录”调用 ConversationPort.openApprovalView(sessionId, recordId)，
 *   成功才关闭弹窗，目标 id 由会话导航端口保留到审批视图消费；失败时在弹窗内提示；
 * - Dialog 基础件提供 role=dialog/aria-modal、Tab 循环、Escape 关闭与焦点还原；
 *   外部使用时通过 returnFocusRef 指定返回焦点（例如权限入口的历史按钮）。
 */
export function HistoryDialog(props: HistoryDialogProps): ReactElement | null {
  const {
    open,
    sessionId,
    onClose,
    portalTarget,
    returnFocusRef,
  } = props
  const services = useClientServices()
  const locale = props.locale ?? services?.locale
  const historyProjection = props.historyProjection ?? services?.historyProjection
  const conversation = props.conversation ?? services?.conversation
  const ui = props.ui ?? services?.ui
  useLocaleRevision(locale)
  // 关闭状态下不占用投影句柄（含宿主会话保留引用），打开时才绑定当前会话。
  const snapshot = useHistorySnapshot(historyProjection, open ? sessionId : null)
  const [detailId, setDetailId] = useState<string | null>(null)
  const [jumpError, setJumpError] = useState<string | null>(null)
  const closeRef = useRef<HTMLButtonElement | null>(null)
  const backRef = useRef<HTMLButtonElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const previousDetailRef = useRef<string | null>(null)

  // 关闭或切换会话时清空弹窗内部选择与错误；下次打开从概览开始。
  useEffect(() => {
    if (!open) {
      previousDetailRef.current = null
      setDetailId(null)
      setJumpError(null)
    }
  }, [open])
  useEffect(() => {
    previousDetailRef.current = null
    setDetailId(null)
    setJumpError(null)
  }, [sessionId])

  // 进入详情时把焦点移到返回链接；返回概览时把焦点还给首张记录卡/关闭按钮。
  useEffect(() => {
    if (!open) {
      previousDetailRef.current = null
      return
    }
    const previous = previousDetailRef.current
    previousDetailRef.current = detailId
    if (detailId !== null) {
      try {
        backRef.current?.focus()
      } catch {
        // 焦点移动失败不影响详情显示。
      }
    } else if (previous !== null) {
      const firstCard = bodyRef.current?.querySelector<HTMLElement>('.war-history-row') ?? null
      try {
        ;(firstCard ?? closeRef.current)?.focus()
      } catch {
        // 同上。
      }
    }
  }, [open, detailId])

  if (!open) return null

  const t = (key: string): string => translate(locale, key)
  const available = snapshot !== undefined && snapshot.available === true
  const records = available && snapshot !== undefined ? snapshot.records : []
  const selected =
    available && detailId !== null
      ? (records.find((record) => record.id === detailId) ?? null)
      : null

  function backToOverview(): void {
    setJumpError(null)
    setDetailId(null)
  }

  function viewFull(): void {
    if (selected === null) return
    let switched = false
    if (conversation !== undefined && typeof conversation.openApprovalView === 'function') {
      try {
        switched = conversation.openApprovalView(sessionId, selected.id) === true
      } catch {
        switched = false
      }
    }
    if (!switched) {
      setJumpError(t('history.jumpFailed'))
      return
    }
    setJumpError(null)
    onClose()
  }

  let body: ReactElement
  if (snapshot === undefined) {
    body = (
      <div className="war-history-empty" role="status">
        <p>{t('history.notReady')}</p>
      </div>
    )
  } else if (!available) {
    body = (
      <div className="war-history-empty" role="status">
        <p>{t('history.unavailable')}</p>
      </div>
    )
  } else if (selected !== null) {
    body = (
      <>
        <CompactRecordDetail record={selected} locale={locale} ui={ui} />
        {jumpError !== null ? (
          <p className="war-history-muted war-history-jump-error" role="alert">
            {jumpError}
          </p>
        ) : null}
      </>
    )
  } else if (records.length === 0) {
    body = (
      <div className="war-history-empty" role="status">
        <p>
          <strong>{t('history.emptyTitle')}</strong>
        </p>
        <p className="war-history-muted">{t('history.emptyDesc')}</p>
      </div>
    )
  } else {
    body = (
      <div className="war-history-rows">
        {records.map((record) => (
          <HistoryRecordCard
            key={record.id}
            record={record}
            locale={locale}
            ui={ui}
            selected={detailId === record.id}
            onSelect={(id) => {
              setJumpError(null)
              setDetailId(id)
            }}
          />
        ))}
      </div>
    )
  }

  return (
    <>
      <StyleSheet css={APPROVALS_STYLE_SHEET} />
      <Dialog
        open={open}
        title={t('history.title')}
        onClose={onClose}
        className="war-history-dialog"
        initialFocusRef={closeRef}
        returnFocusRef={returnFocusRef}
        portalTarget={portalTarget}
        footer={
          selected !== null ? (
            <>
              <Button variant="secondary" onClick={backToOverview}>
                {t('history.back')}
              </Button>
              <Button variant="primary" onClick={viewFull}>
                {t('history.viewFull')}
              </Button>
            </>
          ) : undefined
        }
      >
        <div className="war-history-dialog-toolbar">
          {selected !== null ? (
            <button
              ref={backRef}
              type="button"
              className="war-history-link"
              onClick={backToOverview}
            >
              {t('history.back')}
            </button>
          ) : (
            <span />
          )}
          <button
            ref={closeRef}
            type="button"
            className="war-icon-button"
            aria-label={t('history.close')}
            onClick={onClose}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
        <div className="war-history-dialog-body" ref={bodyRef}>
          {body}
        </div>
      </Dialog>
    </>
  )
}
