/**
 * 功能组件访问端口的唯一 React 上下文。
 * features/ui 不导入 DSH 适配器，也不读取全局对象；端口缺失或位于 Provider 外时
 * useClientServices 返回 null / 缺失字段为 undefined，由组件显式降级。
 */

import { createContext, useContext, type ReactElement, type ReactNode } from 'react'
import type {
  ConversationPort,
  HistoryProjectionPort,
  LocalePort,
  ModelCatalogPort,
  PermissionClientPort,
  SettingsFormPort,
  UiPort,
} from './ports.js'

/**
 * 注入给界面的端口集合。除 locale/ui 外各端口均可缺失（例如宿主未提供远程服务
 * 或配置表单），因此字段允许 undefined，组件必须先判断再调用。
 */
export interface ClientServices {
  readonly permissionClient?: PermissionClientPort | undefined
  readonly modelCatalog?: ModelCatalogPort | undefined
  readonly settingsForm?: SettingsFormPort | undefined
  readonly historyProjection?: HistoryProjectionPort | undefined
  readonly conversation?: ConversationPort | undefined
  readonly locale?: LocalePort | undefined
  readonly ui?: UiPort | undefined
}

export interface ClientServicesProviderProps {
  /** 省略或传 null 与位于 Provider 外等价：不提供任何端口。 */
  readonly services?: ClientServices | null | undefined
  readonly children?: ReactNode
}

/** 默认 null：绝不在模块级构造依赖 window/DSH 的隐式端口。 */
export const ClientServicesContext = createContext<ClientServices | null>(null)

export function ClientServicesProvider({
  services,
  children,
}: ClientServicesProviderProps): ReactElement {
  return (
    <ClientServicesContext.Provider value={services ?? null}>
      {children}
    </ClientServicesContext.Provider>
  )
}

/**
 * 读取当前注入的端口集合。Provider 外返回 null；Provider 内返回的对象可能只
 * 含部分端口，调用方必须检查各端口是否存在后再使用。
 */
export function useClientServices(): ClientServices | null {
  return useContext(ClientServicesContext)
}
