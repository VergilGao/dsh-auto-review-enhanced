import type { ReactElement, ReactNode } from 'react'
import type {
  ReviewAttemptFinish,
  ReviewAttemptOutcome,
  ReviewAttemptPhase,
  ReviewDiagnostics,
  ReviewTextShape,
  ReviewVerdictNormalization,
  ReviewVerdictSource,
} from '../../../shared/history.js'
import type { LocalePort } from '../../ports.js'
import { translate } from '../../ui/translate.js'
import { failureDetailText } from './history-format.js'

const PHASE_KEYS: Readonly<Record<ReviewAttemptPhase, string>> = {
  initial: 'history.diagnostics.phase.initial',
  investigation: 'history.diagnostics.phase.investigation',
  'format-correction': 'history.diagnostics.phase.formatCorrection',
}

const FINISH_KEYS: Readonly<Record<ReviewAttemptFinish, string>> = {
  stop: 'history.diagnostics.finish.stop',
  'tool-calls': 'history.diagnostics.finish.toolCalls',
  'max-tokens': 'history.diagnostics.finish.maxTokens',
  aborted: 'history.diagnostics.finish.aborted',
  error: 'history.diagnostics.finish.error',
  invalid: 'history.diagnostics.finish.invalid',
  missing: 'history.diagnostics.finish.missing',
}

const OUTCOME_KEYS: Readonly<Record<ReviewAttemptOutcome, string>> = {
  accepted: 'history.diagnostics.outcome.accepted',
  investigation: 'history.diagnostics.outcome.investigation',
  'invalid-verdict': 'history.diagnostics.outcome.invalidVerdict',
  'provider-finish-error': 'history.diagnostics.outcome.providerFinishError',
  'invalid-response': 'history.diagnostics.outcome.invalidResponse',
}

const TEXT_SHAPE_KEYS: Readonly<Record<ReviewTextShape, string>> = {
  empty: 'history.diagnostics.textShape.empty',
  'json-object': 'history.diagnostics.textShape.jsonObject',
  'json-fenced': 'history.diagnostics.textShape.jsonFenced',
  'json-double-encoded': 'history.diagnostics.textShape.jsonDoubleEncoded',
  'json-other': 'history.diagnostics.textShape.jsonOther',
  'json-malformed': 'history.diagnostics.textShape.jsonMalformed',
  prose: 'history.diagnostics.textShape.prose',
}

const VERDICT_SOURCE_KEYS: Readonly<Record<ReviewVerdictSource, string>> = {
  'tool-call': 'history.diagnostics.verdictSource.toolCall',
  'plain-text': 'history.diagnostics.verdictSource.plainText',
}

const NORMALIZATION_KEYS: Readonly<Record<ReviewVerdictNormalization, string>> = {
  'strip-bom': 'history.diagnostics.normalization.stripBom',
  trim: 'history.diagnostics.normalization.trim',
  'strip-json-fence': 'history.diagnostics.normalization.stripJsonFence',
  'decode-json-string': 'history.diagnostics.normalization.decodeJsonString',
}

export interface ReviewDiagnosticsCardProps {
  readonly diagnostics: ReviewDiagnostics
  readonly locale?: LocalePort | undefined
}

function DiagnosticField(props: {
  readonly label: string
  readonly children: ReactNode
  readonly wide?: boolean
}): ReactElement {
  return (
    <div className={props.wide === true ? 'war-history-diagnostic-wide' : undefined}>
      <dt>{props.label}</dt>
      <dd>{props.children}</dd>
    </div>
  )
}

/**
 * 脱敏审查诊断卡片：外层延续可折叠控件，内部按模型请求展示中文字段化的结构化读数。
 * 不输出 JSON 文本、模型回复、推理或完整工具参数。
 */
export function ReviewDiagnosticsCard(props: ReviewDiagnosticsCardProps): ReactElement {
  const { diagnostics, locale } = props
  const t = (key: string, params?: Readonly<Record<string, unknown>>): string =>
    translate(locale, key, params)
  const none = t('history.diagnostics.none')

  return (
    <details className="war-history-widget-card war-history-diagnostics" data-war-diagnostics="">
      <summary>
        {t('history.diagnostics.summary', { count: diagnostics.attempts.length })}
      </summary>
      <div className="war-history-diagnostics-body">
        {diagnostics.attempts.map((attempt) => {
          const failureDetail =
            failureDetailText(attempt.failureDetail, locale) ?? none
          return (
            <article
              className="war-history-attempt-card"
              data-war-attempt={attempt.request}
              key={attempt.request}
            >
              <header className="war-history-attempt-head">
                <span className="war-history-attempt-title">
                  {t('history.diagnostics.request', { request: attempt.request })}
                </span>
                <span className="war-history-attempt-outcome">
                  {t('history.diagnostics.outcome')} · {t(OUTCOME_KEYS[attempt.outcome])}
                </span>
              </header>
              <dl className="war-history-diagnostic-grid">
                <DiagnosticField label={t('history.diagnostics.phase')}>
                  {t(PHASE_KEYS[attempt.phase])}
                </DiagnosticField>
                <DiagnosticField label={t('history.diagnostics.finish')}>
                  {t(FINISH_KEYS[attempt.finish])}
                </DiagnosticField>
                <DiagnosticField label={t('history.diagnostics.verdictSource')}>
                  {attempt.verdictSource === null
                    ? none
                    : t(VERDICT_SOURCE_KEYS[attempt.verdictSource])}
                </DiagnosticField>
                <DiagnosticField label={t('history.diagnostics.textShape')}>
                  {attempt.textShape === null
                    ? none
                    : t(TEXT_SHAPE_KEYS[attempt.textShape])}
                </DiagnosticField>
                <DiagnosticField label={t('history.diagnostics.blocks')}>
                  {t('history.diagnostics.blocksValue', {
                    text: attempt.blocks.text,
                    reasoning: attempt.blocks.reasoning,
                    tools: attempt.blocks.toolCalls,
                  })}
                </DiagnosticField>
                <DiagnosticField label={t('history.diagnostics.chars')}>
                  {t('history.diagnostics.charsValue', {
                    text: attempt.textChars,
                    reasoning: attempt.reasoningChars,
                  })}
                </DiagnosticField>
                <DiagnosticField
                  label={t('history.diagnostics.normalizations')}
                  wide
                >
                  {attempt.normalizations.length === 0 ? (
                    none
                  ) : (
                    <span className="war-history-diagnostic-chips">
                      {attempt.normalizations.map((normalization) => (
                        <span
                          className="war-history-diagnostic-chip"
                          key={normalization}
                        >
                          {t(NORMALIZATION_KEYS[normalization])}
                        </span>
                      ))}
                    </span>
                  )}
                </DiagnosticField>
                <DiagnosticField label={t('history.diagnostics.toolCalls')} wide>
                  {attempt.toolCalls.length === 0 ? (
                    none
                  ) : (
                    <span className="war-history-diagnostic-tools">
                      {attempt.toolCalls.map((call, callIndex) => (
                        <span
                          className="war-history-diagnostic-tool"
                          key={`${callIndex}-${call.name}-${call.argsFingerprint}`}
                        >
                          {t('history.diagnostics.toolCallValue', {
                            name: call.name,
                            chars: call.argsChars,
                            fingerprint: call.argsFingerprint,
                          })}
                        </span>
                      ))}
                      {attempt.toolCallsOmitted > 0 ? (
                        <span className="war-history-diagnostic-tool">
                          {t('history.diagnostics.toolCallsOmitted', {
                            count: attempt.toolCallsOmitted,
                          })}
                        </span>
                      ) : null}
                    </span>
                  )}
                </DiagnosticField>
                <DiagnosticField
                  label={t('history.diagnostics.failureDetail')}
                  wide
                >
                  {failureDetail}
                </DiagnosticField>
              </dl>
            </article>
          )
        })}
      </div>
    </details>
  )
}
