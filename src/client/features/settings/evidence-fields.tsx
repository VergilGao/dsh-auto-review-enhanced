import type { ReactElement } from 'react'
import { SETTINGS_LIMITS } from '../../../shared/settings.js'
import { translate } from '../../ui/translate.js'
import { NumberField } from './form-fields.js'
import {
  validationText,
  type NumericField,
  type SettingsCardFieldsProps,
} from './form-model.js'

/** 证据范围卡的固定字段顺序（布局分组，不改变 shared 的规范字段顺序）。 */
const EVIDENCE_FIELDS: readonly NumericField[] = [
  'recentUserMessages',
  'recentToolCalls',
  'maxUserMessageChars',
  'maxToolCallSummaryChars',
]

export type EvidenceFieldsProps = SettingsCardFieldsProps

/** 证据范围卡：最近消息/工具摘要条数与单条字符上限，范围来自共享常量。 */
export function EvidenceFields({
  draft,
  errors,
  disabled,
  locale,
  idPrefix,
  onChange,
}: EvidenceFieldsProps): ReactElement {
  const titleId = `${idPrefix}-evidence-title`
  return (
    <section className="war-settings-card" aria-labelledby={titleId}>
      <h3 id={titleId}>{translate(locale, 'settings.evidence.title')}</h3>
      <p className="war-settings-desc">{translate(locale, 'settings.evidence.description')}</p>
      <div className="war-settings-grid">
        {EVIDENCE_FIELDS.map((field) => {
          const code = errors[field]
          const limits = SETTINGS_LIMITS[field]
          return (
            <NumberField
              key={field}
              id={`${idPrefix}-${field}`}
              label={translate(locale, `settings.${field}.label`)}
              help={translate(locale, `settings.${field}.help`)}
              value={draft[field]}
              min={limits.min}
              max={limits.max}
              disabled={disabled}
              helpId={`${idPrefix}-${field}-help`}
              errorId={`${idPrefix}-${field}-error`}
              error={code === null ? null : validationText(locale, field, code)}
              onChange={(value) => onChange(field, value)}
            />
          )
        })}
      </div>
      <p className="war-inline-note">{translate(locale, 'settings.boundedNote')}</p>
    </section>
  )
}
