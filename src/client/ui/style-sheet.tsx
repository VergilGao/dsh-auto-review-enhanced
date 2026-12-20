import type { ReactElement } from 'react'
import { STYLE_SCOPE, UI_STYLES } from './styles.js'

export interface StyleSheetProps {
  /** 省略时注入共享基础样式；功能层可追加自己的作用域样式文本。 */
  readonly css?: string | undefined
}

/**
 * 通过 React 在原位渲染唯一的 `<style data-war-style>`；
 * 不向 document.head 写入，组件卸载时由 React 自动移除。
 */
export function StyleSheet({ css = UI_STYLES }: StyleSheetProps): ReactElement {
  return <style data-war-style={STYLE_SCOPE}>{css}</style>
}
