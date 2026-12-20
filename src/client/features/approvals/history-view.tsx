import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type ReactElement,
} from 'react'
import { DEFAULTS } from '../../../shared/settings.js'
import type { HistoryRecord } from '../../../shared/history.js'
import {
  filterHistoryRecords,
  historyFilterGroup,
  type HistoryFilter,
} from '../../domain/history.js'
import { historySessionUsage } from '../../domain/usage.js'
import type {
  ConversationPort,
  HistoryProjectionPort,
  LocalePort,
  UiPort,
} from '../../ports.js'
import { useClientServices } from '../../services.js'
import { StyleSheet } from '../../ui/style-sheet.js'
import { translate } from '../../ui/translate.js'
import { HistoryRecordCard, RecordDetail } from './record-detail.js'
import { reportedUsageKeys } from './history-format.js'
import { APPROVALS_STYLE_SHEET } from './styles.js'
import { UsagePill } from './usage-pill.js'
import {
  useHistorySnapshot,
  useLocaleRevision,
  usePendingRecordId,
  useUiState,
} from './use-history.js'

export interface HistoryViewProps {
  readonly sessionId: string
  readonly locale?: LocalePort | undefined
  readonly historyProjection?: HistoryProjectionPort | undefined
  readonly conversation?: ConversationPort | undefined
  readonly ui?: UiPort | undefined
}

const FILTERS: readonly HistoryFilter[] = ['all', 'allowed', 'denied', 'human', 'cancelled']

/** 不依赖全局 DOM 构造器判断事件目标的祖先（按形状读取 closest）。 */
function targetClosest(eventTarget: EventTarget | null, selector: string): boolean {
  if (eventTarget === null || typeof eventTarget !== 'object') return false
  const candidate = eventTarget as { closest?: (query: string) => unknown }
  if (typeof candidate.closest !== 'function') return false
  try {
    return candidate.closest(selector) !== null
  } catch {
    return false
  }
}

/**
 * 会话内审批视图（会话顶部“审批”标签）：
 * - 左侧记录列表（筛选组 + 大小写不敏感搜索）与右侧完整详情构成两个独立滚动区域；
 * - 根节点带 data-conversation-composer-overlay 并为原生输入区预留底部空间，不遮挡输入框；
 * - 通过 HistoryProjectionPort 订阅当前会话快照；端口/快照缺失分别显示未就绪、不可用、空态；
 * - 目标记录 id 来自 ConversationPort.getPendingRecordId：只在对应记录存在并成功选中详情后
 *   才 consume；记录缺失时保留目标并显示“尚未找到”提示，视图卸载重挂也不会丢失目标。
 */
export function HistoryView(props: HistoryViewProps): ReactElement {
  const { sessionId } = props
  const services = useClientServices()
  const locale = props.locale ?? services?.locale
  const historyProjection = props.historyProjection ?? services?.historyProjection
  const conversation = props.conversation ?? services?.conversation
  const ui = props.ui ?? services?.ui
  useLocaleRevision(locale)
  const uiState = useUiState(ui)
  // 只有显式注入的 UiPort 报告窄视口时才启用窄屏焦点管理；宽屏两栏都可见。
  const narrow = uiState.viewport.width > 0 && uiState.viewport.width <= 820
  const snapshot = useHistorySnapshot(historyProjection, sessionId)
  const pendingId = usePendingRecordId(conversation, sessionId)

  const [selection, setSelection] = useState<{ readonly sessionId: string; readonly id: string | null }>({
    sessionId,
    id: null,
  })
  const [detailOpen, setDetailOpen] = useState(false)
  const [filter, setFilter] = useState<HistoryFilter>('all')
  const [query, setQuery] = useState('')

  // 切换会话时清空选择、移动端详情态与筛选/搜索，避免把旧会话状态带入新会话。
  useEffect(() => {
    setSelection({ sessionId, id: null })
    setDetailOpen(false)
    setFilter('all')
    setQuery('')
  }, [sessionId])

  const available = snapshot !== undefined && snapshot.available === true
  const records: readonly HistoryRecord[] =
    snapshot !== undefined && snapshot.available === true ? snapshot.records : []
  const selectedId = selection.sessionId === sessionId ? selection.id : null
  const listRef = useRef<HTMLDivElement | null>(null)
  const backButtonRef = useRef<HTMLButtonElement | null>(null)
  const detailRef = useRef<HTMLDivElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const focusRegionRef = useRef<'list' | 'detail' | null>(null)
  const layoutRef = useRef<{ narrow: boolean; detailOpen: boolean; selectedId: string | null }>({
    narrow,
    detailOpen,
    selectedId: null,
  })

  // 待定位目标：仅当快照可用且记录存在时选中、清空筛选并消费；否则保持待定。
  useEffect(() => {
    if (pendingId === null || snapshot === undefined || snapshot.available !== true) return
    if (!snapshot.records.some((record) => record.id === pendingId)) return
    setSelection({ sessionId, id: pendingId })
    setDetailOpen(true)
    setFilter('all')
    setQuery('')
    if (conversation !== undefined && typeof conversation.consumePendingRecordId === 'function') {
      try {
        conversation.consumePendingRecordId(sessionId, pendingId)
      } catch {
        // 消费失败时目标仍在适配器中；下次记录更新/重新挂载会再次尝试选中。
      }
    }
  }, [pendingId, snapshot, sessionId, conversation])

  // 窄屏（≤820px）通过 CSS 在列表/详情间切换显示。隐藏当前焦点所在面板时，
  // 用布局副作用同步把焦点移到仍可见的对应控件，避免焦点掉到 body：
  // - 打开详情：焦点移到详情返回按钮；
  // - 返回列表：焦点回到当前选中行的打开按钮（过滤后不在列表时回退首行/搜索框）；
  // - 视口从宽变窄或待定位目标切换到另一条：按焦点原本所在区域迁移。
  useLayoutEffect(() => {
    const previous = layoutRef.current
    layoutRef.current = { narrow, detailOpen, selectedId }
    if (!narrow) return
    const focusDetail = (): void => {
      const back = backButtonRef.current
      if (back !== null) {
        try {
          back.focus()
          if (back.matches(':focus')) return
        } catch {
          // 继续退回到详情面板容器。
        }
      }
      try {
        detailRef.current?.focus()
      } catch {
        // 聚焦失败不影响详情显示。
      }
    }
    const focusRow = (): void => {
      const list = listRef.current
      let target: HTMLElement | null = null
      if (list !== null && selectedId !== null) {
        for (const row of list.querySelectorAll<HTMLElement>('.war-history-row')) {
          if (row.getAttribute('data-war-record-id') === selectedId) {
            target = row.querySelector<HTMLButtonElement>('.war-history-row-open')
            break
          }
        }
      }
      if (target === null && list !== null) {
        target = list.querySelector<HTMLButtonElement>('.war-history-row-open')
      }
      if (target === null) target = searchRef.current
      try {
        target?.focus()
      } catch {
        // 没有可聚焦回退目标时不阻塞列表显示。
      }
    }
    if (!previous.detailOpen && detailOpen) {
      focusDetail()
      return
    }
    if (previous.detailOpen && !detailOpen) {
      focusRow()
      return
    }
    if (!previous.narrow && narrow) {
      if (detailOpen && focusRegionRef.current === 'list') focusDetail()
      else if (!detailOpen && focusRegionRef.current === 'detail') focusRow()
      return
    }
    if (previous.selectedId !== selectedId && detailOpen && focusRegionRef.current !== 'detail') {
      focusDetail()
    }
  }, [narrow, detailOpen, selectedId])

  const t = (key: string, params?: Readonly<Record<string, unknown>>): string =>
    translate(locale, key, params)
  const selected =
    available && selectedId !== null
      ? (records.find((record) => record.id === selectedId) ?? null)
      : null
  const pendingMissing =
    pendingId !== null && available && !records.some((record) => record.id === pendingId)

  const counts: Record<HistoryFilter, number> = {
    all: records.length,
    allowed: 0,
    denied: 0,
    human: 0,
    cancelled: 0,
  }
  for (const record of records) counts[historyFilterGroup(record)] += 1

  const filtered = filterHistoryRecords(records, filter, query)
  const sessionUsage = historySessionUsage(records)
  const reportedFields = reportedUsageKeys(records.map((record) => record.usage))

  function choose(id: string): void {
    setSelection({ sessionId, id })
    setDetailOpen(true)
  }

  function handleFocus(event: ReactFocusEvent<HTMLDivElement>): void {
    if (targetClosest(event.target, '.war-history-pane-detail')) focusRegionRef.current = 'detail'
    else if (targetClosest(event.target, '.war-history-pane-list')) focusRegionRef.current = 'list'
    else focusRegionRef.current = null
  }

  function handleBlur(event: ReactFocusEvent<HTMLDivElement>): void {
    const related = event.relatedTarget
    if (related !== null) {
      try {
        if (event.currentTarget.contains(related as never)) return
      } catch {
        // relatedTarget 形状异常时按焦点离开视图处理。
      }
    }
    focusRegionRef.current = null
  }

  let body: ReactElement
  if (snapshot === undefined) {
    body = (
      <div className="war-history-view-state" role="status">
        {t('history.notReady')}
      </div>
    )
  } else if (!available) {
    body = (
      <div className="war-history-view-state" role="status">
        {t('history.unavailable')}
      </div>
    )
  } else if (records.length === 0) {
    body = (
      <div className="war-history-view-state war-history-empty" role="status">
        <strong>{t('history.emptyTitle')}</strong>
        <span>{t('history.emptyDesc')}</span>
      </div>
    )
  } else {
    body = (
      <div className={`war-history-workspace${detailOpen ? ' is-detail-open' : ''}`}>
        <div className="war-history-pane-list" ref={listRef}>
          <div className="war-history-toolbar">
            <div
              className="war-history-filters"
              role="group"
              aria-label={t('history.filterLabel')}
            >
              {FILTERS.map((key) => (
                <button
                  key={key}
                  type="button"
                  className={`war-history-filter${filter === key ? ' is-active' : ''}`}
                  aria-pressed={filter === key}
                  onClick={() => setFilter(key)}
                >
                  {`${t(`history.filter.${key}`)} ${counts[key]}`}
                </button>
              ))}
            </div>
            <input
              ref={searchRef}
              type="search"
              className="war-history-search"
              value={query}
              placeholder={t('history.searchPlaceholder')}
              aria-label={t('history.searchPlaceholder')}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          {filtered.length === 0 ? (
            <div className="war-history-view-state" role="status">
              <span>{t('history.noMatch')}</span>
              <button
                type="button"
                className="war-history-link"
                onClick={() => {
                  setFilter('all')
                  setQuery('')
                }}
              >
                {t('history.clearFilters')}
              </button>
            </div>
          ) : (
            <div className="war-history-rows">
              {filtered.map((record) => (
                <HistoryRecordCard
                  key={record.id}
                  record={record}
                  locale={locale}
                  ui={ui}
                  selected={selectedId === record.id}
                  onSelect={choose}
                />
              ))}
            </div>
          )}
        </div>
        <div
          ref={detailRef}
          tabIndex={-1}
          className={`war-history-pane-detail${selected === null ? ' is-empty' : ''}`}
        >
          {selected !== null ? (
            <>
              <button
                ref={backButtonRef}
                type="button"
                className="war-history-link war-history-mobile-back"
                onClick={() => setDetailOpen(false)}
              >
                {t('history.back')}
              </button>
              <RecordDetail key={selected.id} record={selected} locale={locale} ui={ui} />
            </>
          ) : (
            <p className="war-history-muted">{t('history.selectHint')}</p>
          )}
        </div>
      </div>
    )
  }

  const limit =
    snapshot !== undefined && typeof snapshot.limit === 'number' && Number.isFinite(snapshot.limit)
      ? snapshot.limit
      : DEFAULTS.historyLimit

  let headerUsage: ReactElement | null = null
  if (sessionUsage.hasData) {
    headerUsage = (
      <span className="war-history-session-usage">
        <UsagePill
          usage={sessionUsage}
          locale={locale}
          ui={ui}
          reportedFields={reportedFields}
          tooltip={`${t('history.sessionUsage.label')} · ${t('history.sessionUsage.coverage', {
            reported: sessionUsage.reported,
            requests: sessionUsage.requests,
          })}`}
        />
      </span>
    )
  } else if (snapshot !== undefined && available && records.length > 0) {
    headerUsage = (
      <span className="war-history-session-usage is-unavailable">
        {t('history.sessionUsage.unavailable')}
      </span>
    )
  }

  return (
    <>
      <StyleSheet css={APPROVALS_STYLE_SHEET} />
      <div
        className="war-history-view"
        data-conversation-composer-overlay=""
        data-war-history-view=""
        onFocus={handleFocus}
        onBlur={handleBlur}
      >
        <header className="war-history-view-head">
          <div className="war-history-view-heading">
            <h2>{t('history.fullTitle')}</h2>
            <p>{t('history.subtitle', { limit })}</p>
          </div>
          {headerUsage}
        </header>
        {pendingMissing ? (
          <p className="war-history-target-missing" role="status">
            {t('history.targetMissing', { id: pendingId })}
          </p>
        ) : null}
        {body}
      </div>
    </>
  )
}
