/**
 * 设置表单的无状态字段基础件：标签、帮助、错误与 aria 关联集中在这里，
 * 业务规则（范围、校验、可写性）仍由 shared/domain 与 form-model 决定。
 */

import type { ReactElement, ReactNode } from 'react'

function describedBy(ids: readonly (string | null | undefined)[]): string | undefined {
  const joined = ids.filter((id): id is string => typeof id === 'string' && id.length > 0).join(' ')
  return joined.length > 0 ? joined : undefined
}

export interface NumberFieldProps {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly min: number
  readonly max: number
  readonly disabled: boolean
  readonly help: string
  readonly helpId: string
  readonly error: string | null
  readonly errorId: string
  readonly onChange: (value: string) => void
}

/** 整数输入：范围属性来自 shared/settings 的 SETTINGS_LIMITS。 */
export function NumberField({
  id,
  label,
  value,
  min,
  max,
  disabled,
  help,
  helpId,
  error,
  errorId,
  onChange,
}: NumberFieldProps): ReactElement {
  const invalid = error !== null
  return (
    <div className="war-field">
      <label className="war-field-label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        type="number"
        inputMode="numeric"
        step={1}
        min={min}
        max={max}
        value={value}
        disabled={disabled}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={describedBy([helpId, invalid ? errorId : null])}
        onChange={(event) => onChange(event.target.value)}
      />
      <span className="war-field-help" id={helpId}>
        {help}
      </span>
      {invalid ? (
        <p className="war-field-error" id={errorId}>
          {error}
        </p>
      ) : null}
    </div>
  )
}

export interface SelectFieldProps {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly disabled: boolean
  readonly wide?: boolean | undefined
  readonly invalid?: boolean | undefined
  readonly help?: string | null | undefined
  readonly helpId?: string | undefined
  readonly error?: string | null | undefined
  readonly errorId?: string | undefined
  /** 额外关联的错误说明（例如 provider/model 共享的一条成对错误）。 */
  readonly sharedErrorId?: string | undefined
  readonly onChange: (value: string) => void
  readonly children: ReactNode
}

/** 下拉字段：标签通过 htmlFor 关联，错误与帮助通过 aria-describedby 关联。 */
export function SelectField({
  id,
  label,
  value,
  disabled,
  wide = false,
  invalid = false,
  help = null,
  helpId,
  error = null,
  errorId,
  sharedErrorId,
  onChange,
  children,
}: SelectFieldProps): ReactElement {
  const hasHelp = help !== null && help !== ''
  const hasError = error !== null && error !== ''
  const ariaInvalid = invalid || hasError
  const helpTarget = hasHelp ? helpId : undefined
  const errorTarget = hasError ? errorId : undefined
  return (
    <div className={wide ? 'war-field war-field-wide' : 'war-field'}>
      <label className="war-field-label" htmlFor={id}>
        {label}
      </label>
      <select
        id={id}
        value={value}
        disabled={disabled}
        aria-invalid={ariaInvalid ? true : undefined}
        aria-describedby={describedBy([helpTarget, errorTarget, sharedErrorId])}
        onChange={(event) => onChange(event.target.value)}
      >
        {children}
      </select>
      {hasHelp ? (
        <span className="war-field-help" id={helpId}>
          {help}
        </span>
      ) : null}
      {hasError ? (
        <p className="war-field-error" id={errorId}>
          {error}
        </p>
      ) : null}
    </div>
  )
}
