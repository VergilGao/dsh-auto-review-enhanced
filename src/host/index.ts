import { PLUGIN_ROW_ID } from '../shared/identity.js'
import { buildConfigSchema } from './adapters/dsh/config.js'
import { createHostController } from './app/create-host.js'

/**
 * DSH Host 插件入口：只负责装配。配置 schema 使用宿主提供的 Schemastery peer；
 * 组合与生命周期全部交给 host/app。
 */
export const name = PLUGIN_ROW_ID
export const inject = ['approval', 'permissionPresets', 'llm', 'tools', 'workingDirectory'] as const

export const Config = buildConfigSchema()

interface EffectHost {
  effect(execute: () => () => Promise<void>, label?: string): unknown
}

export function apply(ctx: unknown, config: unknown): void {
  if (
    ctx === null ||
    (typeof ctx !== 'object' && typeof ctx !== 'function') ||
    typeof (ctx as Partial<EffectHost>).effect !== 'function'
  ) {
    throw new TypeError('workspace-auto-review: host context cannot hold the plugin lifecycle')
  }
  const controller = createHostController({ ctx, config })
  // Cordis 在插件卸载或重载时调用 effect 收集到的释放函数；dispose 本身幂等。
  ;(ctx as EffectHost).effect(
    () => () => controller.dispose(),
    'workspace-auto-review lifecycle',
  )
}
