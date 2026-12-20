import type { ReactElement } from 'react'
import { SETTINGS_LIMITS } from '../../../shared/settings.js'
import { translate } from '../../ui/translate.js'
import { NumberField, SelectField } from './form-fields.js'
import { validationText, type SettingsCardFieldsProps } from './form-model.js'

export type ApprovalFieldsProps = SettingsCardFieldsProps

const FAILURE_POLICY_VALUES: readonly { readonly value: string; readonly labelKey: string }[] = [
  { value: 'ask-human', labelKey: 'settings.failurePolicy.askHuman' },
  { value: 'deny', labelKey: 'settings.failurePolicy.deny' },
]

/** 审批与失败策略卡：审查总超时与失败后的处理方式。 */
export function ApprovalFields({
  draft,
  errors,
  disabled,
  locale,
  idPrefix,
  onChange,
}: ApprovalFieldsProps): ReactElement {
  const titleId = `${idPrefix}-approval-title`
  const timeoutError = errors.reviewerTimeoutMs
  const policyError = errors.failurePolicy
  return (
    <section className="war-settings-card" aria-labelledby={titleId}>
      <h3 id={titleId}>{translate(locale, 'settings.approval.title')}</h3>
      <p className="war-settings-desc">{translate(locale, 'settings.approval.description')}</p>
      <div className="war-settings-grid">
        <NumberField
          id={`${idPrefix}-reviewerTimeoutMs`}
          label={translate(locale, 'settings.reviewerTimeoutMs.label')}
          help={translate(locale, 'settings.reviewerTimeoutMs.help')}
          value={draft.reviewerTimeoutMs}
          min={SETTINGS_LIMITS.reviewerTimeoutMs.min}
          max={SETTINGS_LIMITS.reviewerTimeoutMs.max}
          disabled={disabled}
          helpId={`${idPrefix}-reviewerTimeoutMs-help`}
          errorId={`${idPrefix}-reviewerTimeoutMs-error`}
          error={
            timeoutError === null ? null : validationText(locale, 'reviewerTimeoutMs', timeoutError)
          }
          onChange={(value) => onChange('reviewerTimeoutMs', value)}
        />
        <SelectField
          id={`${idPrefix}-failurePolicy`}
          label={translate(locale, 'settings.failurePolicy.label')}
          value={draft.failurePolicy}
          disabled={disabled}
          help={translate(locale, 'settings.failurePolicy.help')}
          helpId={`${idPrefix}-failurePolicy-help`}
          error={policyError === null ? null : validationText(locale, 'failurePolicy', policyError)}
          errorId={`${idPrefix}-failurePolicy-error`}
          onChange={(value) => onChange('failurePolicy', value)}
        >
          {FAILURE_POLICY_VALUES.map((option) => (
            <option key={option.value} value={option.value}>
              {translate(locale, option.labelKey)}
            </option>
          ))}
        </SelectField>
      </div>
    </section>
  )
}

export type HistoryRetentionFieldsProps = SettingsCardFieldsProps

/** 审批历史保留卡：必须最后渲染；只影响每个会话保留的最近记录数量。 */
export function HistoryRetentionFields({
  draft,
  errors,
  disabled,
  locale,
  idPrefix,
  onChange,
}: HistoryRetentionFieldsProps): ReactElement {
  const titleId = `${idPrefix}-history-title`
  const limitError = errors.historyLimit
  return (
    <section className="war-settings-card" aria-labelledby={titleId}>
      <h3 id={titleId}>{translate(locale, 'settings.history.title')}</h3>
      <p className="war-settings-desc">{translate(locale, 'settings.history.description')}</p>
      <div className="war-settings-grid">
        <NumberField
          id={`${idPrefix}-historyLimit`}
          label={translate(locale, 'settings.historyLimit.label')}
          help={translate(locale, 'settings.historyLimit.help')}
          value={draft.historyLimit}
          min={SETTINGS_LIMITS.historyLimit.min}
          max={SETTINGS_LIMITS.historyLimit.max}
          disabled={disabled}
          helpId={`${idPrefix}-historyLimit-help`}
          errorId={`${idPrefix}-historyLimit-error`}
          error={limitError === null ? null : validationText(locale, 'historyLimit', limitError)}
          onChange={(value) => onChange('historyLimit', value)}
        />
      </div>
    </section>
  )
}
