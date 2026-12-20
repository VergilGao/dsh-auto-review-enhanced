/**
 * 权限预设的纯展示与选择动作模型。
 * 不读取 DSH 权限服务、不翻译文案：只根据预设身份键给出稳定 locale key、
 * 图标语义与是否需要风险确认，弹窗与本地化由界面层负责。
 * 官方 auto 的确认与集成属于原生权限界面；本插件只为自建预设和完全权限
 * 增加风险确认，切回其他预设直接执行。
 */

import { PRESET_KEY } from '../../shared/identity.js'

export type PermissionIcon = 'shield' | 'read-only' | 'workspace-write' | 'full-access'

/** 与 client/ports.ts 的 PermissionOption 结构兼容，domain 不反向依赖 ports。 */
export interface PermissionOptionLike {
  readonly value: string
  readonly name: string
  readonly description: string | null
}

export interface PermissionPresentation {
  /** 稳定 locale key；null 表示使用选项自带名称（未知预设）。 */
  readonly labelKey: string | null
  /** 稳定 locale key；null 表示使用选项自带说明。 */
  readonly descriptionKey: string | null
  readonly icon: PermissionIcon | null
  readonly requiresConfirmation: boolean
}

export type SelectionAction = 'none' | 'switch' | 'confirm-full' | 'confirm-workspace'

const READ_ONLY_PRESET = 'read-only'
const WORKSPACE_WRITE_PRESET = 'workspace-write'
const FULL_ACCESS_PRESET = 'danger-full-access'
const OFFICIAL_AUTO_PRESET = 'auto'

const UNKNOWN_PRESENTATION: PermissionPresentation = Object.freeze({
  labelKey: null,
  descriptionKey: null,
  icon: null,
  requiresConfirmation: false,
})

/**
 * 未知预设（含畸形输入）始终返回同一"无本地文案、无图标、无需确认"的形状；
 * 宿主提供的 name/description 仍由界面按原值展示。
 */
export function permissionPresentation(
  option: PermissionOptionLike | null | undefined,
): PermissionPresentation {
  const value = option !== null && option !== undefined ? option.value : ''
  switch (value) {
    case PRESET_KEY:
      // 本插件预设复用原生工作区沙箱，但使用自己的名称、说明与盾牌图标。
      return {
        labelKey: 'workspaceAutoReview.label',
        descriptionKey: 'workspaceAutoReview.description',
        icon: 'shield',
        requiresConfirmation: true,
      }
    case OFFICIAL_AUTO_PRESET:
      return {
        labelKey: 'auto.label',
        descriptionKey: 'auto.description',
        icon: 'shield',
        requiresConfirmation: false,
      }
    case READ_ONLY_PRESET:
      return {
        labelKey: 'permission.readOnly',
        descriptionKey: null,
        icon: 'read-only',
        requiresConfirmation: false,
      }
    case WORKSPACE_WRITE_PRESET:
      return {
        labelKey: 'permission.workspaceWrite',
        descriptionKey: null,
        icon: 'workspace-write',
        requiresConfirmation: false,
      }
    case FULL_ACCESS_PRESET:
      return {
        labelKey: 'permission.fullAccess',
        descriptionKey: null,
        icon: 'full-access',
        requiresConfirmation: true,
      }
    default:
      return UNKNOWN_PRESENTATION
  }
}

/**
 * 选择预设时的动作表：
 * - 空目标或与当前相同 → none；
 * - 目标为完全权限且尚未选中 → confirm-full；
 * - 目标为本插件预设且尚未选中 → confirm-workspace（无论当前是原生、官方 auto
 *   还是完全权限，启用本插件预设前都必须确认）；
 * - 其余（切到/切离只读、工作区修改、官方 auto 或未知预设，含离开本插件预设）
 *   → switch，不弹本插件的确认。
 */
export function selectionAction(
  currentValue: string | null | undefined,
  targetValue: string | null | undefined,
): SelectionAction {
  if (typeof targetValue !== 'string' || targetValue.length === 0) return 'none'
  if (targetValue === currentValue) return 'none'
  if (targetValue === FULL_ACCESS_PRESET) return 'confirm-full'
  if (targetValue === PRESET_KEY) return 'confirm-workspace'
  return 'switch'
}
