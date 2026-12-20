import type { ReviewerReasonLanguage } from '../../shared/settings.js'

// 使用纯标准 JavaScript 校验 BCP 47 形状；本模块不读取宿主 locale。
const LANGUAGE_TAG = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u

/** 判断输入是否为可安全写入提示词的 BCP 47 形状语言标签。 */
export function isLanguageTag(value: unknown): value is string {
  return typeof value === 'string' && LANGUAGE_TAG.test(value)
}

/**
 * 选择审查理由语言标签。
 * 显式 zh/en 始终优先；auto 依次使用有效的已保存 DSH 偏好、有效的系统
 * locale，最后回退到 en。任何非法标签都被忽略，绝不进入提示词。
 */
export function selectReviewLanguage(
  configured: ReviewerReasonLanguage,
  dshPreference: unknown,
  systemLocale: unknown,
): string {
  if (configured === 'zh' || configured === 'en') return configured
  if (isLanguageTag(dshPreference)) return dshPreference
  if (isLanguageTag(systemLocale)) return systemLocale
  return 'en'
}
