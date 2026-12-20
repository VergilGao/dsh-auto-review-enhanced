import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
} from 'react'
import {
  formatCompactTokens,
  formatExactTokens,
  type HistorySessionUsage,
} from '../../domain/usage.js'
import type { LocalePort, UiPort, UiViewport } from '../../ports.js'
import { useClientServices } from '../../services.js'
import { translate } from '../../ui/translate.js'
import { useUiState } from './use-history.js'

export interface UsagePillProps {
  /** 由 historySessionUsage 聚合的会话或单条用量；hasData=false 时不渲染。 */
  readonly usage: HistorySessionUsage
  readonly locale?: LocalePort | undefined
  /** 显式传入时覆盖 ClientServices.ui，用于弹层视口定位与捕获阶段 keydown 订阅。 */
  readonly ui?: UiPort | undefined
  /** 胶囊的 title 提示；省略时使用本地化用量读数。 */
  readonly tooltip?: string | undefined
  readonly className?: string | undefined
  /**
   * 实际报告过的 history.usage.* 字段键集合；省略时展示全部非零项。
   * 传入后只列出真正报告过的计数器，缺失字段不会显示成 0。
   */
  readonly reportedFields?: ReadonlySet<string> | undefined
}

interface PopupPosition {
  readonly left: number
  readonly top: number
}

function UsageDatabaseIcon(): ReactElement {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.15}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <ellipse cx="8" cy="4" rx="5" ry="2" />
      <path d="M3 4v8c0 1.1 2.24 2 5 2s5-.9 5-2V4" />
      <path d="M3 8c0 1.1 2.24 2 5 2s5-.9 5-2" />
    </svg>
  )
}

function computePosition(anchor: HTMLElement, viewport: UiViewport): PopupPosition {
  const rect = anchor.getBoundingClientRect()
  const width = Math.min(300, Math.max(0, viewport.width - 16))
  const margin = 8
  const left = Math.min(
    Math.max(margin, rect.left),
    Math.max(margin, viewport.width - width - margin),
  )
  const estimatedHeight = 240
  let top = rect.bottom + 6
  if (
    top + estimatedHeight > viewport.height - margin &&
    rect.top - estimatedHeight - 6 >= margin
  ) {
    top = rect.top - estimatedHeight - 6
  }
  return { left: Math.max(margin, left), top: Math.max(margin, top) }
}

/**
 * 审批用量胶囊：显示紧凑总用量与缓存命中率，点击弹出精确明细。
 * - 只使用端口与 React 状态；弹层定位读取 UiPort 的视口，不访问浏览器全局对象；
 * - 点击/Enter/Space 只切换弹层，点击事件停止冒泡，不触发外层记录卡打开；
 * - 打开时渲染透明遮罩承接外部点击并关闭弹层；弹层打开期间通过 UiPort 的捕获阶段
 *   keydown 订阅消费 Escape（无论焦点在何处都先于外层 Dialog），并保留胶囊/弹层
 *   自身的 React keydown 兜底（UiPort 无该能力时焦点位于控件上可用）；
 * - 遮罩与弹层内联渲染在同一层叠上下文中，不移出到宿主根门户，避免盖住展开的胶囊；
 * - 零/缺失缓存写入与未知/缺失的缓存命中率不渲染对应读数；无已报告用量时不渲染胶囊。
 */
export function UsagePill(props: UsagePillProps): ReactElement | null {
  const { usage, ui: explicitUi, tooltip, className, reportedFields } = props
  const services = useClientServices()
  const locale = props.locale ?? services?.locale
  const ui = explicitUi ?? services?.ui
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState<PopupPosition | null>(null)
  const anchorRef = useRef<HTMLSpanElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const uiState = useUiState(ui)
  const isOpen = open && usage.hasData
  const hasViewport = uiState.viewport.width > 0 && uiState.viewport.height > 0
  const fixed = isOpen && hasViewport

  // 弹层定位：打开或视口变化时基于锚点 rect 与 UiPort 视口重新计算。
  useEffect(() => {
    if (!fixed) {
      setPosition(null)
      return
    }
    const anchor = anchorRef.current
    if (anchor === null) {
      setPosition(null)
      return
    }
    setPosition(computePosition(anchor, uiState.viewport))
  }, [fixed, uiState.viewport])

  // 弹层打开期间在宿主捕获层消费 Escape：即使焦点已被 Tab/点击移到其他控件，
  // 或处于 HistoryDialog 的模态树中，也先关闭本弹层并阻止事件到达 Dialog。
  useEffect(() => {
    if (!isOpen) return undefined
    const subscribeKeyDown = ui?.subscribeKeyDown
    if (ui === undefined || typeof subscribeKeyDown !== 'function') return undefined
    let off: (() => void) | undefined
    try {
      off = subscribeKeyDown.call(ui, (event: KeyboardEvent) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        try {
          buttonRef.current?.focus()
        } catch {
          // 焦点还原失败不影响弹层关闭。
        }
      })
    } catch {
      off = undefined
    }
    return () => {
      if (typeof off === 'function') {
        try {
          off()
        } catch {
          // 退订异常不影响组件卸载。
        }
      }
    }
  }, [isOpen, ui])

  if (!usage.hasData) return null

  const popupTitle = translate(locale, 'history.usage.popupTitle')
  const tokenText = (value: number): string =>
    translate(locale, 'history.usage.tokens', { value: formatExactTokens(value) })
  const totalReading = translate(locale, 'history.usage.tokens', {
    value: formatCompactTokens(usage.totalTokens),
  })
  const reported = (key: string): boolean =>
    reportedFields === undefined || reportedFields.has(key)
  // 没有 reportedFields 时，只有确实出现正数缓存读取才认为命中率可呈现；
  // 有 reportedFields 时必须明确报告过 cacheReadTokens（显式 0 是合法读数）。
  const cacheReadReported =
    reportedFields === undefined
      ? usage.cacheReadTokens > 0
      : reportedFields.has('history.usage.cacheRead')
  const cacheHitPercent =
    usage.cacheHitPercent !== null && cacheReadReported ? usage.cacheHitPercent : null
  const cacheReading =
    cacheHitPercent === null
      ? null
      : translate(locale, 'history.usage.cacheHit', { percent: cacheHitPercent })
  const reading = cacheReading === null ? totalReading : `${totalReading} · ${cacheReading}`
  const ariaLabel = translate(locale, 'history.usage.pillAria', {
    title: popupTitle,
    reading,
  })
  const rows: Array<{ readonly key: string; readonly label: string; readonly value: string }> = [
    {
      key: 'history.usage.total',
      label: translate(locale, 'history.usage.total'),
      value: tokenText(usage.totalTokens),
    },
  ]
  if (cacheHitPercent !== null) {
    rows.push({
      key: 'history.usage.cacheHitLabel',
      label: translate(locale, 'history.usage.cacheHitLabel'),
      value: `${cacheHitPercent}%`,
    })
  }
  if (reported('history.usage.input')) {
    rows.push({
      key: 'history.usage.uncachedInput',
      label: translate(locale, 'history.usage.uncachedInput'),
      value: tokenText(usage.uncachedInputTokens),
    })
  }
  if (reported('history.usage.cacheRead')) {
    rows.push({
      key: 'history.usage.cacheRead',
      label: translate(locale, 'history.usage.cacheRead'),
      value: tokenText(usage.cacheReadTokens),
    })
  }
  // 只有实际报告了正数缓存写入时才显示该行；零或缺失都不显示。
  if (usage.cacheWriteTokens > 0 && reported('history.usage.cacheWrite')) {
    rows.push({
      key: 'history.usage.cacheWrite',
      label: translate(locale, 'history.usage.cacheWrite'),
      value: tokenText(usage.cacheWriteTokens),
    })
  }
  if (reported('history.usage.output')) {
    rows.push({
      key: 'history.usage.output',
      label: translate(locale, 'history.usage.output'),
      value: tokenText(usage.outputTokens),
    })
  }

  function stop(event: ReactMouseEvent): void {
    event.stopPropagation()
  }

  function closeFromBackdrop(event: ReactMouseEvent<HTMLDivElement>): void {
    event.stopPropagation()
    setOpen(false)
  }

  function handlePopupKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    setOpen(false)
    buttonRef.current?.focus()
  }

  let popupStyle: CSSProperties | undefined
  if (fixed) {
    popupStyle =
      position === null
        ? { position: 'fixed', left: 8, top: 8, visibility: 'hidden' }
        : { position: 'fixed', left: position.left, top: position.top }
  }

  const popup = (
    <div
      className={`war-usage-popup${fixed ? '' : ' is-inline'}`}
      role="dialog"
      aria-label={popupTitle}
      style={popupStyle}
      onClick={stop}
      onKeyDown={handlePopupKeyDown}
      onMouseDown={stop}
    >
      <div className="war-usage-popup-head">
        <span className="war-usage-popup-title">
          <UsageDatabaseIcon />
          <span>{popupTitle}</span>
        </span>
      </div>
      <dl className="war-usage-popup-rows">
        {rows.map((row) => (
          <div key={row.key} style={{ display: 'contents' }}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
  const overlay = (
    <>
      <div
        className="war-usage-backdrop"
        data-war-usage-backdrop=""
        aria-hidden="true"
        onClick={closeFromBackdrop}
        onMouseDown={closeFromBackdrop}
      />
      {popup}
    </>
  )

  const anchorClass =
    typeof className === 'string' && className.length > 0
      ? `war-usage-anchor ${className}`
      : 'war-usage-anchor'

  return (
    <span ref={anchorRef} className={anchorClass}>
      <button
        ref={buttonRef}
        type="button"
        className="war-usage-pill"
        title={tooltip ?? reading}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        onClick={(event) => {
          event.stopPropagation()
          setOpen((value) => !value)
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !isOpen) return
          event.preventDefault()
          event.stopPropagation()
          setOpen(false)
        }}
      >
        <UsageDatabaseIcon />
        <span className="war-usage-reading">{totalReading}</span>
        {cacheReading === null ? null : (
          <>
            <span className="war-usage-sep" aria-hidden="true">
              ·
            </span>
            <span className="war-usage-reading">{cacheReading}</span>
          </>
        )}
      </button>
      {isOpen ? (
        overlay
      ) : null}
    </span>
  )
}
