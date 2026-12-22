import { useState, type MouseEvent as ReactMouseEvent, type ReactElement } from 'react'
import type { HistoryRecord } from '../../../shared/history.js'
import { historyStatusTone } from '../../domain/history.js'
import {
  formatExactTokens,
  historySessionUsage,
  historyUsageRounds,
  type HistoryUsageRound,
} from '../../domain/usage.js'
import type { LocalePort, UiPort } from '../../ports.js'
import { useClientServices } from '../../services.js'
import { translate } from '../../ui/translate.js'
import {
  deciderLabel,
  delegationText,
  detailTime,
  durationLabel,
  failureCodeText,
  failureDetailText,
  formatHistoryTime,
  isoTime,
  recordSummary,
  reportedUsageKeys,
  rowTime,
  statusLabel,
} from './history-format.js'
import { Timeline, hasTimelineStages } from './timeline.js'
import { UsagePill } from './usage-pill.js'
import { useLocaleRevision } from './use-history.js'

export interface HistoryRecordCardProps {
  readonly record: HistoryRecord
  readonly locale?: LocalePort | undefined
  readonly ui?: UiPort | undefined
  readonly selected?: boolean | undefined
  readonly onSelect: (id: string) => void
}

/** 不依赖全局 DOM 构造器判断事件目标是否位于交互控件内（按形状读取 closest）。 */
function isWithinInteractive(eventTarget: EventTarget | null): boolean {
  if (eventTarget === null || typeof eventTarget !== 'object') return false
  const candidate = eventTarget as { closest?: (selector: string) => unknown }
  if (typeof candidate.closest !== 'function') return false
  try {
    return (
      candidate.closest('button, [role="dialog"], a, input, select, textarea') !== null
    )
  } catch {
    return true
  }
}

/**
 * 审批记录列表卡：卡片容器本身不是交互控件；打开记录的是内部独立的原生 button
 * （.war-history-row-open），用量胶囊是它的兄弟节点而非子节点，因此既不会把
 * button 嵌套进 role=button 的 presentational children，也不会从辅助技术中隐藏胶囊。
 * 卡片容器仍承接按钮之外空白区域的鼠标点击；胶囊点击停止冒泡，不会误开记录。
 */
export function HistoryRecordCard(props: HistoryRecordCardProps): ReactElement {
  const { record, selected = false, onSelect } = props
  const services = useClientServices()
  const locale = props.locale ?? services?.locale
  const ui = props.ui ?? services?.ui
  useLocaleRevision(locale)

  const tone = historyStatusTone(record)
  const summary = recordSummary(record, locale)
  const usage = historySessionUsage([{ usage: record.usage }])
  const reportedFields = reportedUsageKeys([record.usage])
  const time = rowTime(record)
  const iso = isoTime(time)

  function handleCardClick(event: ReactMouseEvent<HTMLDivElement>): void {
    if (event.target === event.currentTarget) {
      onSelect(record.id)
      return
    }
    if (!isWithinInteractive(event.target)) onSelect(record.id)
  }

  function openRecord(event: ReactMouseEvent<HTMLButtonElement>): void {
    event.stopPropagation()
    onSelect(record.id)
  }

  return (
    <div
      className={`war-history-row${selected ? ' is-selected' : ''}`}
      data-war-record-id={record.id}
      onClick={handleCardClick}
    >
      <button
        type="button"
        className="war-history-row-open"
        aria-pressed={selected}
        onClick={openRecord}
      >
        <span className="war-history-row-top">
          <span className={`war-history-badge is-${tone}`}>{statusLabel(record, locale)}</span>
          <span className="war-history-tool">{record.toolName || '—'}</span>
          <time className="war-history-time" dateTime={iso}>
            {formatHistoryTime(time, false, locale)}
          </time>
        </span>
        <span className="war-history-row-sub">{deciderLabel(record, locale)}</span>
        <span className="war-history-row-summary">{summary}</span>
      </button>
      {usage.hasData ? (
        <UsagePill
          usage={usage}
          locale={locale}
          ui={ui}
          className="war-history-row-usage"
          reportedFields={reportedFields}
        />
      ) : record.model !== null && record.model !== undefined && record.model.provider !== '' ? (
        <span className="war-history-row-usage is-unavailable">
          {translate(locale, 'history.usage.notRecorded')}
        </span>
      ) : null}
    </div>
  )
}

export interface CompactRecordDetailProps {
  readonly record: HistoryRecord
  readonly locale?: LocalePort | undefined
  readonly ui?: UiPort | undefined
}

/**
 * 弹窗概览内的紧凑详情：与完整详情使用同一个 war-history-facts 布局类；
 * 只显示决定者/时间/调用 ID、审批原因、摘要、失败详情与转人工说明。
 */
export function CompactRecordDetail(props: CompactRecordDetailProps): ReactElement {
  const { record } = props
  const services = useClientServices()
  const locale = props.locale ?? services?.locale
  useLocaleRevision(locale)

  const tone = historyStatusTone(record)
  const summary = recordSummary(record, locale)
  const failureDetail = failureDetailText(record.failureDetail, locale)
  const time = detailTime(record)

  return (
    <div className="war-history-compact" data-war-record-id={record.id}>
      <div className="war-history-detail-head">
        <span className={`war-history-badge is-${tone}`}>{statusLabel(record, locale)}</span>
        <span className="war-history-tool">{record.toolName || '—'}</span>
      </div>
      <dl className="war-history-facts" data-war-facts="compact">
        <div>
          <dt>{translate(locale, 'history.field.decider')}</dt>
          <dd>{deciderLabel(record, locale)}</dd>
        </div>
        <div>
          <dt>{translate(locale, 'history.field.time')}</dt>
          <dd>
            <time dateTime={isoTime(time)}>{formatHistoryTime(time, true, locale)}</time>
          </dd>
        </div>
        {typeof record.callId === 'string' && record.callId.length > 0 ? (
          <div>
            <dt>{translate(locale, 'history.field.callId')}</dt>
            <dd className="war-history-mono">{record.callId}</dd>
          </div>
        ) : null}
      </dl>
      {typeof record.approvalReason === 'string' && record.approvalReason.length > 0 ? (
        <p className="war-history-quote">
          <strong>{translate(locale, 'history.field.requestReason')}</strong>{' '}
          {record.approvalReason}
        </p>
      ) : null}
      {summary.length > 0 ? (
        <p className={`war-history-summary is-${tone}`}>{summary}</p>
      ) : null}
      {failureDetail !== null ? (
        <p className="war-history-muted war-history-failure-detail">{failureDetail}</p>
      ) : null}
      {record.status === 'delegated' ? (
        <p className="war-history-muted">{translate(locale, 'history.delegatedNote')}</p>
      ) : null}
    </div>
  )
}

export interface RecordDetailProps {
  readonly record: HistoryRecord
  readonly locale?: LocalePort | undefined
  readonly ui?: UiPort | undefined
}

/**
 * 完整审批记录详情：
 * 结论/决定者/时间/耗时/调用 ID、裁决理由、失败码与详情、转人工原因、模型与配置快照、
 * 证据统计、完整待审参数、用量胶囊与分次列表、内嵌右侧浮动时间线。
 * 记录只含脱敏后的契约字段，不展示提示词、原始模型回复或推理内容。
 */
export function RecordDetail(props: RecordDetailProps): ReactElement {
  const { record } = props
  const services = useClientServices()
  const locale = props.locale ?? services?.locale
  const ui = props.ui ?? services?.ui
  useLocaleRevision(locale)
  const [usageExpanded, setUsageExpanded] = useState(false)
  const t = (key: string, params?: Readonly<Record<string, unknown>>): string =>
    translate(locale, key, params)

  const tone = historyStatusTone(record)
  const hasTimeline = hasTimelineStages(record.times)
  const verdictReason =
    record.verdict !== null &&
    record.verdict !== undefined &&
    typeof record.verdict.reason === 'string' &&
    record.verdict.reason.length > 0
      ? record.verdict.reason
      : ''
  const failure = failureCodeText(record.failureCode, locale)
  const failureDetail = failureDetailText(record.failureDetail, locale)
  const delegation = delegationText(record.delegationReason, locale)
  const meterUsage =
    record.usage !== null && record.usage !== undefined
      ? historySessionUsage([{ usage: record.usage }])
      : null
  const rounds = historyUsageRounds(record.usage)
  const reportedFields = reportedUsageKeys([record.usage])
  const coverage =
    meterUsage === null
      ? ''
      : t('history.usage.coverage', {
          reported: meterUsage.reported,
          requests: meterUsage.requests,
        })
  // 完整待审参数必须逐字保留：不解析、不重排、不经过 JSON 数字/重复键归一化。
  const argumentsDisplay =
    typeof record.arguments === 'string' && record.arguments.length > 0 ? record.arguments : null

  const config = record.config
  const evidence = record.evidence

  function roundSegments(round: HistoryUsageRound): Array<{ readonly label: string; readonly value: string }> {
    const segments: Array<{ readonly label: string; readonly value: string }> = []
    const roundFields = new Set(round.fields.map((field) => field.key))
    if (round.usage.cacheHitPercent !== null && roundFields.has('history.usage.cacheRead')) {
      segments.push({
        label: t('history.usage.cacheHitLabel'),
        value: `${round.usage.cacheHitPercent}%`,
      })
    }
    if (roundFields.has('history.usage.input')) {
      segments.push({
        label: t('history.usage.uncachedInput'),
        value: t('history.usage.tokens', {
          value: formatExactTokens(round.usage.uncachedInputTokens),
        }),
      })
    }
    if (roundFields.has('history.usage.cacheRead')) {
      segments.push({
        label: t('history.usage.cacheRead'),
        value: t('history.usage.tokens', { value: formatExactTokens(round.usage.cacheReadTokens) }),
      })
    }
    // 分次明细只列出该轮实际报告且非零的缓存写入；零/缺失不显示。
    if (roundFields.has('history.usage.cacheWrite') && round.usage.cacheWriteTokens > 0) {
      segments.push({
        label: t('history.usage.cacheWrite'),
        value: t('history.usage.tokens', { value: formatExactTokens(round.usage.cacheWriteTokens) }),
      })
    }
    if (roundFields.has('history.usage.output')) {
      segments.push({
        label: t('history.usage.output'),
        value: t('history.usage.tokens', { value: formatExactTokens(round.usage.outputTokens) }),
      })
    }
    // 只有 totalTokens 被报告的极端情况：至少保留该轮已报告的总计。
    if (segments.length === 0 && roundFields.has('history.usage.total')) {
      segments.push({
        label: t('history.usage.total'),
        value: t('history.usage.tokens', { value: formatExactTokens(round.usage.totalTokens) }),
      })
    }
    return segments
  }

  return (
    <article
      className={`war-history-full${hasTimeline ? ' has-stages-float' : ''}`}
      aria-label={t('history.detailTitle')}
      data-war-record-id={record.id}
    >
      {hasTimeline ? <Timeline times={record.times} locale={locale} /> : null}
      <div className="war-history-full-head">
        <span className={`war-history-badge is-${tone}`}>{statusLabel(record, locale)}</span>
        <div className="war-history-full-tool">
          <strong>{record.toolName || '—'}</strong>
          <span className="war-history-muted">
            <time dateTime={isoTime(record.createdAt)}>
              {formatHistoryTime(record.createdAt, true, locale)}
            </time>
          </span>
        </div>
      </div>
      <dl className="war-history-facts" data-war-facts="full">
        <div>
          <dt>{t('history.field.decider')}</dt>
          <dd>{deciderLabel(record, locale)}</dd>
        </div>
        <div>
          <dt>{t('history.field.duration')}</dt>
          <dd>{durationLabel(record, locale)}</dd>
        </div>
        <div>
          <dt>{t('history.field.callId')}</dt>
          <dd className="war-history-mono">{record.callId || '—'}</dd>
        </div>
      </dl>
      <div className="war-history-rule" aria-hidden="true" />
      <section className="war-history-section" aria-label={t('history.section.review')}>
        <h4>{t('history.section.review')}</h4>
        {typeof record.approvalReason === 'string' && record.approvalReason.length > 0 ? (
          <p className="war-history-quote">
            <strong>{t('history.field.requestReason')}</strong> {record.approvalReason}
          </p>
        ) : null}
        {verdictReason.length > 0 && record.verdict !== null ? (
          <div className="war-history-reason">
            <span className="war-history-label">
              {t(
                record.verdict.decision === 'deny'
                  ? 'history.field.denyReason'
                  : 'history.field.allowReason',
              )}
            </span>
            <p>{verdictReason}</p>
          </div>
        ) : null}
        {failure !== null ? (
          <p className="war-history-field-line">
            <strong>{t('history.field.failureReason')}</strong> {failure}
          </p>
        ) : null}
        {failureDetail !== null ? (
          <p className="war-history-muted war-history-failure-detail">{failureDetail}</p>
        ) : null}
        {delegation !== null ? (
          <p className="war-history-field-line">
            <strong>{t('history.field.delegationReason')}</strong> {delegation}
          </p>
        ) : null}
        {record.status === 'delegated' ? (
          <p className="war-history-muted">{t('history.delegatedNote')}</p>
        ) : null}
        {record.model !== null && record.model !== undefined ? (
          <div className="war-history-model" data-war-model="">
            <span className="war-history-label">{t('history.field.modelRoute')}</span>
            <span className="war-history-mono">
              {record.model.provider || '—'} / {record.model.model || '—'}
            </span>
            <span className="war-history-sep" aria-hidden="true">
              ·
            </span>
            <span className="war-history-label">{t('history.field.reasoningEffort')}</span>
            <span>{record.model.reasoningEffort || t('history.defaultEffort')}</span>
          </div>
        ) : null}
        {meterUsage !== null ? (
          meterUsage.hasData ? (
            <>
              <div className="war-history-usage-line" data-war-usage="">
                <span className="war-history-label">{t('history.field.usage')}</span>
                <UsagePill
                  usage={meterUsage}
                  locale={locale}
                  ui={ui}
                  reportedFields={reportedFields}
                />
              </div>
              {rounds.length > 0 ? (
                <button
                  type="button"
                  className="war-history-usage-toggle"
                  aria-expanded={usageExpanded}
                  aria-label={t(
                    usageExpanded ? 'history.usage.collapse' : 'history.usage.expand',
                  )}
                  onClick={() => setUsageExpanded((value) => !value)}
                >
                  <span>{coverage}</span>
                  <span
                    className={`war-history-usage-chevron${usageExpanded ? ' is-open' : ''}`}
                    aria-hidden="true"
                  >
                    ▾
                  </span>
                </button>
              ) : (
                <p className="war-history-muted">{coverage}</p>
              )}
              {meterUsage.missing > 0 ? (
                <p className="war-history-muted">{t('history.usage.partial')}</p>
              ) : null}
              {usageExpanded && rounds.length > 0 ? (
                <ol
                  className="war-history-usage-rounds"
                  aria-label={t('history.usage.roundsTitle')}
                >
                  {rounds.map((round) => {
                    const segments = roundSegments(round)
                    return (
                      <li key={round.request} data-war-request={round.request}>
                        <span className="war-history-round-index">
                          {t('history.usage.round', { request: round.request })}
                        </span>{' '}
                        {segments.map((segment, index) => (
                          <span key={`${round.request}-${segment.label}-${index}`}>
                            {index > 0 ? (
                              <span className="war-history-round-sep" aria-hidden="true">
                                {' · '}
                              </span>
                            ) : null}
                            <span className="war-history-round-label">{segment.label} </span>
                            <span className="war-history-round-value">{segment.value}</span>
                          </span>
                        ))}
                      </li>
                    )
                  })}
                </ol>
              ) : null}
            </>
          ) : (
            <p className="war-history-muted war-history-usage-unavailable">
              <strong>{t('history.field.usage')}</strong>{' '}
              <span>{t('history.usage.unavailable')}</span>
            </p>
          )
        ) : null}
        {evidence !== null && evidence !== undefined ? (
          <div className="war-history-evidence" data-war-evidence="">
            <p>
              {t('history.evidenceLine', {
                users: evidence.userMessages,
                tools: evidence.toolCalls,
                chars: evidence.pendingArgsChars,
              })}
            </p>
            <p className="war-history-muted">
              {t(evidence.truncated ? 'history.evidenceTruncated' : 'history.evidenceComplete')}
            </p>
          </div>
        ) : (
          <p className="war-history-muted">{t('history.noEvidence')}</p>
        )}
        {config !== null && config !== undefined ? (
          <div className="war-history-config" data-war-config="">
            <h5 className="war-history-subheading">{t('history.field.configSnapshot')}</h5>
            <dl className="war-history-config-grid">
              <div>
                <dt>{t('settings.recentUserMessages.label')}</dt>
                <dd>{config.recentUserMessages}</dd>
              </div>
              <div>
                <dt>{t('settings.recentToolCalls.label')}</dt>
                <dd>{config.recentToolCalls}</dd>
              </div>
              <div>
                <dt>{t('settings.maxUserMessageChars.label')}</dt>
                <dd>{config.maxUserMessageChars}</dd>
              </div>
              <div>
                <dt>{t('settings.maxToolCallSummaryChars.label')}</dt>
                <dd>{config.maxToolCallSummaryChars}</dd>
              </div>
              <div>
                <dt>{t('settings.reviewerMaxRounds.label')}</dt>
                <dd>{config.reviewerMaxRounds}</dd>
              </div>
              <div>
                <dt>{t('settings.reviewerReasonLanguage.label')}</dt>
                <dd>{t(`settings.reviewerReasonLanguage.${config.reviewerReasonLanguage}`)}</dd>
              </div>
              <div>
                <dt>{t('settings.reviewerTimeoutMs.label')}</dt>
                <dd>{config.reviewerTimeoutMs}</dd>
              </div>
              <div>
                <dt>{t('settings.failurePolicy.label')}</dt>
                <dd>
                  {t(
                    config.failurePolicy === 'deny'
                      ? 'settings.failurePolicy.deny'
                      : 'settings.failurePolicy.askHuman',
                  )}
                </dd>
              </div>
              {config.reviewerDenyPolicy !== undefined ? (
                <div>
                  <dt>{t('settings.reviewerDenyPolicy.label')}</dt>
                  <dd>
                    {t(
                      config.reviewerDenyPolicy === 'ask-human'
                        ? 'settings.reviewerDenyPolicy.askHuman'
                        : 'settings.reviewerDenyPolicy.deny',
                    )}
                  </dd>
                </div>
              ) : null}
            </dl>
          </div>
        ) : null}
      </section>
      <div className="war-history-rule" aria-hidden="true" />
      <section className="war-history-section" aria-label={t('history.field.arguments')}>
        {argumentsDisplay !== null ? (
          <div className="war-history-args">
            <div className="war-history-args-head">
              <span className="war-history-label">{t('history.field.arguments')}</span>
            </div>
            <pre className="war-history-code" tabIndex={0}>
              {argumentsDisplay}
            </pre>
          </div>
        ) : (
          <p className="war-history-muted">{t('history.field.noArguments')}</p>
        )}
      </section>
      {record.diagnostics !== undefined &&
      record.diagnostics !== null &&
      record.diagnostics.attempts.length > 0 ? (
        <details className="war-history-diagnostics" data-war-diagnostics="">
          <summary>
            {t('history.diagnostics.summary', { count: record.diagnostics.attempts.length })}
          </summary>
          <pre className="war-history-code war-history-diagnostics-data" tabIndex={0}>
            {JSON.stringify(record.diagnostics, null, 2)}
          </pre>
        </details>
      ) : null}
      <p className="war-history-record-id">
        {t('history.field.recordId')} · {record.id}
      </p>
    </article>
  )
}
