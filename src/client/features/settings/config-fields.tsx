import type { ReactElement } from 'react'
import { SETTINGS_LIMITS, type SettingsField } from '../../../shared/settings.js'
import { translate } from '../../ui/translate.js'
import { NumberField, SelectField } from './form-fields.js'
import { validationText, type SettingsCardFieldsProps } from './form-model.js'

export type ReviewConfigFieldsProps = SettingsCardFieldsProps

const LANGUAGE_VALUES: readonly { readonly value: string; readonly labelKey: string }[] = [
  { value: 'auto', labelKey: 'settings.reviewerReasonLanguage.auto' },
  { value: 'zh', labelKey: 'settings.reviewerReasonLanguage.zh' },
  { value: 'en', labelKey: 'settings.reviewerReasonLanguage.en' },
]

const FAILURE_POLICY_VALUES: readonly { readonly value: string; readonly labelKey: string }[] = [
  { value: 'ask-human', labelKey: 'settings.failurePolicy.askHuman' },
  { value: 'deny', labelKey: 'settings.failurePolicy.deny' },
]

const REVIEWER_DENY_POLICY_VALUES: readonly { readonly value: string; readonly labelKey: string }[] =
  [
    { value: 'deny', labelKey: 'settings.reviewerDenyPolicy.deny' },
    { value: 'ask-human', labelKey: 'settings.reviewerDenyPolicy.askHuman' },
  ]

/** 合并的审查配置卡：调查轮次/语言、超时/历史上限、失败策略/模型拒绝处理。 */
export function ReviewConfigFields({
  draft,
  errors,
  disabled,
  locale,
  idPrefix,
  onChange,
}: ReviewConfigFieldsProps): ReactElement {
  const titleId = `${idPrefix}-config-title`
  const field: SettingsField = 'reviewerMaxRounds'
  const roundsError = errors[field]
  const languageError = errors.reviewerReasonLanguage
  const timeoutError = errors.reviewerTimeoutMs
  const historyError = errors.historyLimit
  const failureError = errors.failurePolicy
  const denyError = errors.reviewerDenyPolicy
  return (
    <section className="war-settings-card" aria-labelledby={titleId}>
      <h3 id={titleId}>{translate(locale, 'settings.config.title')}</h3>
      <p className="war-settings-desc">{translate(locale, 'settings.config.description')}</p>
      <div className="war-settings-grid">
        <NumberField
          id={`${idPrefix}-${field}`}
          label={translate(locale, `settings.${field}.label`)}
          help={translate(locale, `settings.${field}.help`)}
          value={draft[field]}
          min={SETTINGS_LIMITS[field].min}
          max={SETTINGS_LIMITS[field].max}
          disabled={disabled}
          helpId={`${idPrefix}-${field}-help`}
          errorId={`${idPrefix}-${field}-error`}
          error={roundsError === null ? null : validationText(locale, field, roundsError)}
          onChange={(value) => onChange(field, value)}
        />
        <SelectField
          id={`${idPrefix}-reviewerReasonLanguage`}
          label={translate(locale, 'settings.reviewerReasonLanguage.label')}
          value={draft.reviewerReasonLanguage}
          disabled={disabled}
          help={translate(locale, 'settings.reviewerReasonLanguage.help')}
          helpId={`${idPrefix}-reviewerReasonLanguage-help`}
          error={
            languageError === null
              ? null
              : validationText(locale, 'reviewerReasonLanguage', languageError)
          }
          errorId={`${idPrefix}-reviewerReasonLanguage-error`}
          onChange={(value) => onChange('reviewerReasonLanguage', value)}
        >
          {LANGUAGE_VALUES.map((option) => (
            <option key={option.value} value={option.value}>
              {translate(locale, option.labelKey)}
            </option>
          ))}
        </SelectField>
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
          error={historyError === null ? null : validationText(locale, 'historyLimit', historyError)}
          onChange={(value) => onChange('historyLimit', value)}
        />
        <SelectField
          id={`${idPrefix}-failurePolicy`}
          label={translate(locale, 'settings.failurePolicy.label')}
          value={draft.failurePolicy}
          disabled={disabled}
          help={translate(locale, 'settings.failurePolicy.help')}
          helpId={`${idPrefix}-failurePolicy-help`}
          error={failureError === null ? null : validationText(locale, 'failurePolicy', failureError)}
          errorId={`${idPrefix}-failurePolicy-error`}
          onChange={(value) => onChange('failurePolicy', value)}
        >
          {FAILURE_POLICY_VALUES.map((option) => (
            <option key={option.value} value={option.value}>
              {translate(locale, option.labelKey)}
            </option>
          ))}
        </SelectField>
        <SelectField
          id={`${idPrefix}-reviewerDenyPolicy`}
          label={translate(locale, 'settings.reviewerDenyPolicy.label')}
          value={draft.reviewerDenyPolicy}
          disabled={disabled}
          help={translate(locale, 'settings.reviewerDenyPolicy.help')}
          helpId={`${idPrefix}-reviewerDenyPolicy-help`}
          error={denyError === null ? null : validationText(locale, 'reviewerDenyPolicy', denyError)}
          errorId={`${idPrefix}-reviewerDenyPolicy-error`}
          onChange={(value) => onChange('reviewerDenyPolicy', value)}
        >
          {REVIEWER_DENY_POLICY_VALUES.map((option) => (
            <option key={option.value} value={option.value}>
              {translate(locale, option.labelKey)}
            </option>
          ))}
        </SelectField>
      </div>
    </section>
  )
}
