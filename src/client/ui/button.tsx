import { forwardRef, type ButtonHTMLAttributes, type ReactElement } from 'react'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'

export interface ButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type'> {
  readonly variant?: ButtonVariant | undefined
  readonly type?: 'button' | 'submit' | 'reset' | undefined
}

/**
 * 基础按钮：默认 type="button"，避免在表单里误触发提交；
 * 变体只使用 `war-` 作用域样式，ref、事件与其余原生按钮属性原样透传。
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', type = 'button', className, ...rest },
  ref,
): ReactElement {
  const classNames = ['war-btn', `war-btn-${variant}`]
  if (typeof className === 'string' && className.length > 0) classNames.push(className)
  return <button {...rest} ref={ref} type={type} className={classNames.join(' ')} />
})
