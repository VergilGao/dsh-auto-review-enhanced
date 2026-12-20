/**
 * Client 端口：界面与功能组件依赖的窄接口。
 * 这里不导入 DSH、React 或浏览器对象；具体实现只存在于 client/adapters/dsh，
 * 由组合入口通过 ClientServices 注入。所有释放函数必须幂等。
 */

import type { HistorySnapshot } from '../shared/history.js'
import type { Settings } from '../shared/settings.js'

/** 权限目录中的一个可选项。value 是宿主与预设身份键，不由界面改写。 */
export interface PermissionOption {
  readonly value: string
  readonly name: string
  /** 宿主提供的说明；缺失时为 null，界面按 value 取本地化说明。 */
  readonly description: string | null
}

/**
 * 规范化后的权限目录：options 按宿主顺序列出全部可选预设，
 * defaultOptions/defaultPreset 只用于新会话默认值，不覆盖原生配置。
 */
export interface PermissionCatalog {
  readonly options: readonly PermissionOption[]
  readonly defaultOptions: readonly PermissionOption[]
  readonly defaultPreset: string
}

/**
 * 权限预设客户端端口。
 * list 读取完整目录；setPreset 切换指定活动会话的预设，只有宿主接受才兑现；
 * subscribe 在目录变化（预设增删或宿主连接代际变化）时通知调用方重新 list。
 */
export interface PermissionClientPort {
  list(): Promise<PermissionCatalog>
  setPreset(sessionId: string, preset: string): Promise<void>
  subscribe(listener: () => void): () => void
}

export interface ModelReasoningEffortOption {
  readonly id: string
  readonly name: string
  readonly description: string | null
}

export interface ModelReasoning {
  readonly efforts: readonly ModelReasoningEffortOption[]
  /** 模型适配器默认推理强度；缺失时为 null。 */
  readonly defaultEffort: string | null
}

/** 一个可选模型；reasoning 缺失表示该模型不暴露推理强度选项。 */
export interface ModelCatalogEntry {
  readonly id: string
  readonly name: string
  readonly description: string | null
  readonly reasoning: ModelReasoning | null
}

/** 按提供方分组的模型目录。 */
export interface ModelProvider {
  readonly id: string
  readonly name: string
  readonly models: readonly ModelCatalogEntry[]
}

export interface ModelCatalog {
  readonly providers: readonly ModelProvider[]
}

/**
 * 模型目录端口。目录只用于表单选择；保存值时仍由共享设置校验约束
 * provider/model 成对出现，不因目录暂时不可用而清空已保存值。
 */
export interface ModelCatalogPort {
  list(): Promise<ModelCatalog>
}

/** 设置表单的原子写入操作，与宿主设置路径操作的语义一致。 */
export interface FormSetOperation {
  readonly op: 'set'
  /** 路径第一段是 Settings 字段名；当前表单只写单段字段。 */
  readonly path: readonly string[]
  readonly value: unknown
}

export interface FormUnsetOperation {
  readonly op: 'unset'
  readonly path: readonly string[]
}

export type FormOperation = FormSetOperation | FormUnsetOperation

export type SettingsMutationFailureReason = 'conflict' | 'rejected' | 'unavailable'

/**
 * mutate 的结果：成功为 { ok: true }；宿主拒绝/版本冲突/不可用以 ok:false
 * 返回原因与可展示消息，调用方据此保留草稿并提示；传输失败仍以异常拒绝。
 * conflict 表示服务端修订号已前移，上层应提示加载最新值而不是丢弃草稿。
 */
export type SettingsMutationResult =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly reason: SettingsMutationFailureReason
      readonly message: string | null
    }

/**
 * 设置表单快照。value 为经共享校验规范化后的 Settings；加载中、不可用或
 * 校验失败时为 null，此时 writable 必须为 false，界面不得提交写入。
 * revision 是下一次 mutate 的版本栅栏；尚无宿主视图时为 null。
 */
export interface SettingsFormSnapshot {
  readonly status: 'loading' | 'ready' | 'unavailable'
  readonly value: Settings | null
  readonly revision: number | null
  readonly writable: boolean
}

/**
 * 设置表单端口。getSnapshot 返回稳定引用直到变化；subscribe 在外部快照更新时
 * 通知；mutate 提交操作与显式 revision，永不缓存或恢复上层脏草稿。
 */
export interface SettingsFormPort {
  getSnapshot(): SettingsFormSnapshot
  subscribe(listener: () => void): () => void
  mutate(
    operations: readonly FormOperation[],
    revision: number | undefined,
  ): Promise<SettingsMutationResult>
}

/**
 * 单个会话的只读审批历史投影句柄。
 * getSnapshot 返回共享 HistorySnapshot；尚未绑定、投影未到达或已释放时为
 * undefined。available=false 的快照表示宿主未提供该投影，界面应显示不可用。
 */
export interface HistoryProjectionHandle {
  getSnapshot(): HistorySnapshot | undefined
  subscribe(listener: () => void): () => void
  /** 释放会话绑定与监听；幂等，释放后 getSnapshot 返回 undefined。 */
  dispose(): void
}

/**
 * 审批历史投影端口。open 按会话打开只读投影；会话无绑定或投影服务缺失时
 * 返回 undefined，不抛错。宿主投影键与归档会话读取细节只留在适配器。
 */
export interface HistoryProjectionPort {
  open(sessionId: string): HistoryProjectionHandle | undefined
}

/**
 * 会话与视图导航端口。
 * - getCurrentSessionId 返回当前活动会话 id，无会话时为 null；
 * - subscribe 在当前会话变化、待定位记录变化时通知；
 * - openApprovalView 切换到指定会话的审批视图（可同时携带待定位记录 id），
 *   返回是否成功切换；待定位记录保持可读直到审批视图消费或新目标覆盖；
 * - getPendingRecordId 读取指定会话尚未消费的目标记录 id；
 * - consumePendingRecordId 仅在目标匹配时清除，避免误清后来写入的目标。
 */
export interface ConversationPort {
  getCurrentSessionId(): string | null
  subscribe(listener: () => void): () => void
  openApprovalView(sessionId: string, recordId?: string): boolean
  getPendingRecordId(sessionId: string): string | null
  consumePendingRecordId(sessionId: string, recordId: string): void
}

export type LocaleParams = Readonly<Record<string, unknown>>

/**
 * 国际化端口。t 按当前语言查找字典，缺失时沿回退语言查找；仍缺失时返回 key
 * 并产生可见诊断，不抛错。模板只做简单的 `{name}` 参数插值，未提供的占位符
 * 原样保留。getLanguage 返回当前语言 id；subscribe 在语言或字典变化时通知。
 */
export interface LocalePort {
  t(key: string, params?: LocaleParams): string
  getLanguage(): string
  subscribe(listener: () => void): () => void
}

export type ThemeScheme = 'light' | 'dark'

export interface UiViewport {
  readonly width: number
  readonly height: number
}

/**
 * 界面宿主快照：
 * - portalHost 是组合入口注入的 DSH 宿主目标；未注入或缺失时为 null，
 *   界面必须原位安全退化，不得自行查询 DOM、回退 document.body 或挂载 React 根；
 * - theme 是解析后的亮/暗方案，只用于分支展示，不替代 DSH 的 CSS 变量；
 * - viewport 是窗口视口尺寸（CSS 像素），非浏览器环境为 0×0。
 */
export interface UiState {
  readonly portalHost: Element | null
  readonly theme: ThemeScheme
  readonly viewport: UiViewport
}

/**
 * 界面宿主端口。getSnapshot 在主题、窗口尺寸或宿主目标变化前返回稳定引用；
 * subscribe 订阅主题与窗口（resize）变化，返回幂等退订。
 */
export interface UiPort {
  getSnapshot(): UiState
  subscribe(listener: () => void): () => void
  /**
   * 订阅宿主全局 keydown（捕获阶段，先于 React 根与 Dialog 的冒泡处理）。
   * 最上层弹层可在事件到达底层控件/Dialog 前消费 Escape 并阻止冒泡；
   * 返回幂等退订。非浏览器环境或能力缺失时可为 undefined 或空实现。
   */
  subscribeKeyDown?(listener: (event: KeyboardEvent) => void): () => void
}
