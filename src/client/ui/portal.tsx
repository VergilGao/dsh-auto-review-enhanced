import { useEffect, useState, type ReactElement, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useClientServices } from '../services.js'
import type { UiPort } from '../ports.js'

export interface PortalProps {
  readonly children?: ReactNode
  /** 省略时读取注入的 UiPort；显式 null 强制原位退化。 */
  readonly target?: Element | null | undefined
}

function isPortalTarget(value: unknown): value is Element {
  if (value === null || typeof value !== 'object') return false
  try {
    const nodeType = (value as { nodeType?: unknown }).nodeType
    return typeof nodeType === 'number' && nodeType > 0
  } catch {
    return false
  }
}

function readPortalHost(ui: UiPort | undefined): Element | null {
  if (ui === undefined) return null
  try {
    const host = ui.getSnapshot().portalHost
    return isPortalTarget(host) ? host : null
  } catch {
    return null
  }
}

/**
 * 弹层宿主：只使用显式 target 或 ClientServices 注入的 UiPort.portalHost。
 * 省略 target 时订阅 UiPort，宿主变化会移动 Portal 内容并清理旧宿主上的节点；
 * 卸载时退订。显式 target（含 null）不订阅，由调用方控制去留。
 * 宿主缺失时原位渲染子节点，绝不回退到 document.body，也不自行创建 React 根。
 */
export function Portal({ children, target }: PortalProps): ReactElement {
  const services = useClientServices()
  const ui = target === undefined ? services?.ui : undefined
  const [host, setHost] = useState<Element | null>(() => readPortalHost(ui))

  useEffect(() => {
    if (ui === undefined) {
      setHost(null)
      return undefined
    }
    let active = true
    let reading = false
    const read = (): void => {
      if (!active || reading) return
      reading = true
      try {
        setHost(readPortalHost(ui))
      } finally {
        reading = false
      }
    }
    // 同步一次，覆盖首次渲染到订阅之间发生的宿主变化。
    read()
    let off: (() => void) | undefined
    try {
      off = ui.subscribe(read)
    } catch {
      off = undefined
    }
    return () => {
      active = false
      if (typeof off === 'function') {
        try {
          off()
        } catch {
          // 宿主退订异常不阻止 Portal 卸载。
        }
      }
    }
  }, [ui])

  const resolved =
    target !== undefined
      ? isPortalTarget(target)
        ? target
        : null
      : ui === undefined
        ? null
        : host
  if (resolved === null) return <>{children}</>
  return <>{createPortal(children, resolved)}</>
}
