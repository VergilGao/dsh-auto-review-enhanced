import {
  useEffect,
  useId,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react'
import { Portal } from './portal.js'

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  '[contenteditable="true"]',
  '[tabindex]',
].join(',')

function isDisabledElement(element: HTMLElement): boolean {
  if (element.getAttribute('aria-disabled') === 'true') return true
  if ('disabled' in element && (element as { disabled?: unknown }).disabled === true) return true
  try {
    // 覆盖 disabled fieldset 的后代控件；不能只检查元素自身的 disabled 属性。
    if (element.matches(':disabled')) return true
  } catch {
    // 运行环境不支持 :disabled 匹配时沿用上面的属性检查。
  }
  return false
}

function isElementHidden(element: HTMLElement): boolean {
  let current: HTMLElement | null = element
  while (current !== null) {
    if (current.hidden) return true
    if (current.getAttribute('aria-hidden') === 'true') return true
    if (current.hasAttribute('inert') || (current as { inert?: unknown }).inert === true) {
      return true
    }
    if (current.getAttribute('aria-disabled') === 'true') return true
    try {
      const style = getComputedStyle(current)
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.visibility === 'collapse' ||
        style.getPropertyValue('content-visibility') === 'hidden'
      ) {
        return true
      }
    } catch {
      // 取不到计算样式时仍按属性/祖先语义隐藏判断。
    }
    current = current.parentElement
  }
  return false
}

function focusableElements(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) =>
      element.tabIndex >= 0 && !isDisabledElement(element) && !isElementHidden(element),
  )
}

function canRestoreFocus(element: Element | null): element is HTMLElement {
  if (element === null || element === document.body) return false
  if (!('focus' in element) || typeof (element as HTMLElement).focus !== 'function') return false
  if ((element as HTMLElement).isConnected === false) return false
  return !isDisabledElement(element as HTMLElement)
}

export interface DialogProps {
  readonly open: boolean
  readonly title: ReactNode
  /** 标题行右侧的操作（例如关闭按钮）；存在时标题与操作包在 .war-modal-head 中。 */
  readonly headerAction?: ReactNode | undefined
  readonly description?: ReactNode | undefined
  readonly children?: ReactNode | undefined
  readonly footer?: ReactNode | undefined
  readonly onClose: () => void
  /** 点击遮罩是否关闭；默认 true。 */
  readonly closeOnBackdrop?: boolean | undefined
  /** false 时忽略 Escape 与遮罩（用于提交中不可关闭的确认框）。 */
  readonly dismissible?: boolean | undefined
  /** 打开后优先聚焦的元素；必须位于对话框内部且未禁用。 */
  readonly initialFocusRef?: RefObject<HTMLElement | null> | undefined
  /** 关闭或卸载后恢复焦点的元素；省略时恢复打开前的 activeElement。 */
  readonly returnFocusRef?: RefObject<HTMLElement | null> | undefined
  readonly className?: string | undefined
  readonly portalTarget?: Element | null | undefined
}

/**
 * 受控模态对话框基础件：
 * - 打开时渲染 role="dialog" aria-modal，标题/说明分别关联 aria-labelledby/aria-describedby；
 * - Tab/Shift+Tab 在对话框内循环，初始焦点可由 initialFocusRef 指定；
 * - Escape 与遮罩按下关闭（dismissible 为 false 时忽略）；
 * - 关闭或卸载时把焦点还原到打开前的元素（或 returnFocusRef）。
 */
export function Dialog({
  open,
  title,
  headerAction,
  description,
  children,
  footer,
  onClose,
  closeOnBackdrop = true,
  dismissible = true,
  initialFocusRef,
  returnFocusRef,
  className,
  portalTarget,
}: DialogProps): ReactElement | null {
  const baseId = useId()
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const titleId = `${baseId}-title`
  const descriptionId = `${baseId}-description`
  const hasDescription =
    description !== undefined && description !== null && description !== false && description !== ''
  const hasHeaderAction =
    headerAction !== undefined && headerAction !== null && headerAction !== false
  const hasFooter = footer !== undefined && footer !== null && footer !== false

  useEffect(() => {
    if (!open) return undefined
    const previous = document.activeElement
    const explicitReturn = returnFocusRef?.current ?? null
    const dialog = dialogRef.current
    if (dialog === null) return undefined
    const requested = initialFocusRef?.current ?? null
    let target: HTMLElement
    if (
      requested !== null &&
      dialog.contains(requested) &&
      !isDisabledElement(requested) &&
      !isElementHidden(requested)
    ) {
      target = requested
    } else {
      target = focusableElements(dialog)[0] ?? dialog
    }
    target.focus()
    return () => {
      const preferred = explicitReturn ?? previous
      if (canRestoreFocus(preferred)) preferred.focus()
    }
  }, [open, initialFocusRef, returnFocusRef])

  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (dismissible) onClose()
      return
    }
    if (event.key !== 'Tab') return
    const dialog = dialogRef.current
    if (dialog === null) return
    const focusables = focusableElements(dialog)
    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    if (first === undefined || last === undefined) {
      event.preventDefault()
      dialog.focus()
      return
    }
    const active = document.activeElement
    const index = active instanceof HTMLElement ? focusables.indexOf(active) : -1
    if (event.shiftKey) {
      if (index <= 0) {
        event.preventDefault()
        last.focus()
      }
    } else if (index === -1 || index === focusables.length - 1) {
      event.preventDefault()
      first.focus()
    }
  }

  function handleBackdropClick(event: ReactMouseEvent<HTMLDivElement>): void {
    if (event.target !== event.currentTarget) return
    if (dismissible && closeOnBackdrop) onClose()
  }

  if (!open) return null
  const modalClass =
    className === undefined || className.length === 0 ? 'war-modal' : `war-modal ${className}`
  return (
    <Portal target={portalTarget}>
      <div
        className="war-backdrop"
        data-war-backdrop=""
        onClick={handleBackdropClick}
      >
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={hasDescription ? descriptionId : undefined}
          className={modalClass}
          tabIndex={-1}
          onKeyDown={handleKeyDown}
        >
          {hasHeaderAction ? (
            <div className="war-modal-head">
              <h2 id={titleId} className="war-modal-title">
                {title}
              </h2>
              {headerAction}
            </div>
          ) : (
            <h2 id={titleId} className="war-modal-title">
              {title}
            </h2>
          )}
          {hasDescription ? (
            <p id={descriptionId} className="war-modal-desc">
              {description}
            </p>
          ) : null}
          {children}
          {hasFooter ? <div className="war-modal-actions">{footer}</div> : null}
        </div>
      </div>
    </Portal>
  )
}
