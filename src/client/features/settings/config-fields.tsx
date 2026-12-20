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

/** 审查配置卡：调查轮次与审查意见语言建议。 */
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
      </div>
    </section>
  )
}
