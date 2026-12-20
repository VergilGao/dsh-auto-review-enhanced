import type { LocaleParams, LocalePort } from '../ports.js'

/**
 * 统一读取 LocalePort：缺失端口或 t 抛错/返回空串时退回 key，
 * 组件内不保存任何中英文硬编码文案。
 */
export function translate(
  locale: LocalePort | null | undefined,
  key: string,
  params?: LocaleParams,
): string {
  if (locale === null || locale === undefined || typeof locale.t !== 'function') return key
  try {
    const value = locale.t(key, params)
    return typeof value === 'string' && value.length > 0 ? value : key
  } catch {
    return key
  }
}

/** 从任意拒绝原因中提取可展示消息；不假设一定 Error 实例。 */
export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message
  if (typeof error === 'object' && error !== null) {
    try {
      const message = (error as { message?: unknown }).message
      if (typeof message === 'string' && message.length > 0) return message
    } catch {
      // 读取异常对象的 message 失败时退回 String(error)。
    }
  }
  try {
    return String(error)
  } catch {
    return 'error'
  }
}
