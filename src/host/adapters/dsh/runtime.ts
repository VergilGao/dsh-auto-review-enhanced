import type { LoggerPort } from '../../../core/ports.js'

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return value !== null && (typeof value === 'object' || typeof value === 'function')
}

/**
 * 读取 DSH 服务：优先调用可用的 ctx.get(name)，否则退回属性访问。
 * 任何缺失、抛错或非对象上下文都按“服务不可用”返回 undefined，由调用方降级。
 */
export function getService(ctx: unknown, name: string): unknown {
  if (!isObjectLike(ctx)) return undefined

  let getter: unknown
  try {
    getter = ctx.get
  } catch {
    getter = undefined
  }
  if (typeof getter === 'function') {
    try {
      const value = getter.call(ctx, name)
      if (value !== undefined && value !== null) return value
    } catch {
      // ctx.get 失败时仍尝试直接属性；桥接对象可能只实现其一。
    }
  }

  try {
    return ctx[name]
  } catch {
    return undefined
  }
}

const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const
type LogLevel = (typeof LOG_LEVELS)[number]

/**
 * 把宿主 logger 收窄为只接收单条消息的 LoggerPort。
 * 日志只是旁路观察：属性读取、同步抛错和异步拒绝都不得逃逸到审批决策。
 */
export function toLoggerPort(logger: unknown): LoggerPort {
  const methods: Partial<Record<LogLevel, (message: string) => unknown>> = {}
  if (isObjectLike(logger)) {
    for (const level of LOG_LEVELS) {
      try {
        const method = logger[level]
        if (typeof method === 'function') {
          methods[level] = method as (message: string) => unknown
        }
      } catch {
        // 个别属性读取失败不妨碍其他级别日志。
      }
    }
  }

  const invoke = (level: LogLevel, message: string): void => {
    const method = methods[level]
    if (method === undefined) return
    try {
      const result = method.call(logger, message)
      if (isObjectLike(result)) {
        let then: unknown
        try {
          then = result.then
        } catch {
          return
        }
        if (typeof then === 'function') {
          void Promise.resolve(result).catch(() => {})
        }
      }
    } catch {
      // 日志实现异常由适配器吞掉，不改变调用结果。
    }
  }

  return {
    debug: (message: string) => invoke('debug', message),
    info: (message: string) => invoke('info', message),
    warn: (message: string) => invoke('warn', message),
    error: (message: string) => invoke('error', message),
  }
}
