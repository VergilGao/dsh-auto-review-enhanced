import type { ReactElement } from 'react'
import type { HistoryTimes } from '../../../shared/history.js'
import type { LocalePort } from '../../ports.js'
import { useClientServices } from '../../services.js'
import { translate } from '../../ui/translate.js'
import { finiteTime, formatHistoryTime, isoTime } from './history-format.js'
import { useLocaleRevision } from './use-history.js'

export interface TimelineProps {
  readonly times: HistoryTimes
  readonly locale?: LocalePort | undefined
}

const STAGES: ReadonlyArray<readonly [keyof HistoryTimes, string]> = [
  ['requestedAt', 'history.stage.requested'],
  ['evidenceReadyAt', 'history.stage.evidence'],
  ['reviewStartedAt', 'history.stage.reviewStarted'],
  ['verdictAt', 'history.stage.verdict'],
  ['delegatedAt', 'history.stage.delegated'],
  ['finishedAt', 'history.stage.finished'],
]

/** 指定时刻是否会在时间线上形成一个阶段。 */
export function hasTimelineStages(times: HistoryTimes | null | undefined): boolean {
  if (times === null || times === undefined) return false
  return STAGES.some(([field]) => finiteTime(times[field]) !== null)
}

/**
 * 处理时间线：按固定阶段顺序只列出实际记录的有限时间戳；无效值直接省略。
 * RecordDetail 把该卡片作为右浮动 aside 内嵌在详情顶部，窄屏由作用域样式取消浮动。
 */
export function Timeline({ times, locale }: TimelineProps): ReactElement | null {
  const services = useClientServices()
  const resolvedLocale = locale ?? services?.locale
  useLocaleRevision(resolvedLocale)

  const stages = STAGES.filter(([field]) => finiteTime(times[field]) !== null)
  if (stages.length === 0) return null

  return (
    <aside
      className="war-history-stages-float"
      aria-label={translate(resolvedLocale, 'history.section.stages')}
      data-war-timeline=""
    >
      <h4>{translate(resolvedLocale, 'history.section.stages')}</h4>
      <ol className="war-history-stages">
        {stages.map(([field, key]) => {
          const value = times[field]
          return (
            <li key={field} data-war-stage={field}>
              <span>{translate(resolvedLocale, key)}</span>
              <time dateTime={isoTime(value)}>{formatHistoryTime(value, true, resolvedLocale)}</time>
            </li>
          )
        })}
      </ol>
    </aside>
  )
}
