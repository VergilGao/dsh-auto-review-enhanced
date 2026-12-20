/**
 * 审查失败的稳定错误类型。
 * 核心只抛出带安全错误码的 ReviewFailure；错误消息可进入日志或界面，
 * 不得携带凭据或模型原始输出。detail 只保存可枚举的安全分类标签。
 */
export type ReviewFailureCode =
  | 'INVALID_VERDICT'
  | 'INVALID_SETTINGS'
  | 'PENDING_CALL_NOT_FOUND'
  | 'EVIDENCE_UNAVAILABLE'
  | 'REVIEWER_NOT_CONFIGURED'
  | 'REVIEWER_MODEL_UNAVAILABLE'
  | 'REVIEWER_ROUND_LIMIT'
  | 'REVIEWER_FAILED'
  | 'REVIEWER_TIMEOUT'
  | 'CANCELLED'

export class ReviewFailure extends Error {
  readonly code: ReviewFailureCode
  declare readonly detail?: string

  constructor(code: ReviewFailureCode, message: string, detail?: string) {
    super(message)
    this.name = 'ReviewFailure'
    this.code = code
    // 只有提供 detail 时才定义自有属性，保持可选字段语义。
    if (detail !== undefined) this.detail = detail
  }
}
