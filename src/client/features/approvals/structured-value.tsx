import type { ReactElement } from 'react'
import type { LocalePort } from '../../ports.js'
import { translate } from '../../ui/translate.js'

type StructuredValueNode =
  | { readonly kind: 'object'; readonly entries: readonly StructuredEntry[] }
  | { readonly kind: 'array'; readonly items: readonly StructuredValueNode[] }
  | { readonly kind: 'string'; readonly value: string }
  | { readonly kind: 'literal'; readonly raw: string }

interface StructuredEntry {
  readonly key: string
  readonly value: StructuredValueNode
}

/**
 * 无损解析合法 JSON，用于字段化展示待审参数。
 * 数字保留原始字面量（不转成可能丢精度的 Number），对象保留重复键和原始顺序；
 * 任意外形不合法时返回 null，由调用方退回到只读原始文本控件。
 */
export function parseStructuredJson(raw: string): StructuredValueNode | null {
  try {
    JSON.parse(raw)
  } catch {
    return null
  }
  const text = raw
  let index = 0
  const whitespace = /[\u0009\u000a\u000d\u0020]/u
  const numberPattern = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/u

  function skipWhitespace(): void {
    while (index < text.length && whitespace.test(text[index] ?? '')) index += 1
  }

  function parseString(): string {
    const start = index
    if (text[index] !== '"') throw new SyntaxError('expected string')
    index += 1
    while (index < text.length) {
      const character = text[index]
      if (character === '\\') {
        index += 2
        continue
      }
      if (character === '"') {
        index += 1
        const value: unknown = JSON.parse(text.slice(start, index))
        if (typeof value !== 'string') throw new SyntaxError('expected string')
        return value
      }
      index += 1
    }
    throw new SyntaxError('unterminated string')
  }

  function parseValue(): StructuredValueNode {
    skipWhitespace()
    const character = text[index]
    if (character === '{') return parseObject()
    if (character === '[') return parseArray()
    if (character === '"') return { kind: 'string', value: parseString() }
    for (const literal of ['true', 'false', 'null']) {
      if (text.startsWith(literal, index)) {
        index += literal.length
        return { kind: 'literal', raw: literal }
      }
    }
    const number = numberPattern.exec(text.slice(index))?.[0]
    if (number === undefined || number.length === 0) throw new SyntaxError('expected value')
    index += number.length
    return { kind: 'literal', raw: number }
  }

  function parseObject(): StructuredValueNode {
    index += 1
    skipWhitespace()
    const entries: StructuredEntry[] = []
    if (text[index] === '}') {
      index += 1
      return { kind: 'object', entries }
    }
    while (index < text.length) {
      skipWhitespace()
      const key = parseString()
      skipWhitespace()
      if (text[index] !== ':') throw new SyntaxError('expected colon')
      index += 1
      entries.push({ key, value: parseValue() })
      skipWhitespace()
      const separator = text[index]
      if (separator === ',') {
        index += 1
        continue
      }
      if (separator === '}') {
        index += 1
        return { kind: 'object', entries }
      }
      throw new SyntaxError('expected object separator')
    }
    throw new SyntaxError('unterminated object')
  }

  function parseArray(): StructuredValueNode {
    index += 1
    skipWhitespace()
    const items: StructuredValueNode[] = []
    if (text[index] === ']') {
      index += 1
      return { kind: 'array', items }
    }
    while (index < text.length) {
      items.push(parseValue())
      skipWhitespace()
      const separator = text[index]
      if (separator === ',') {
        index += 1
        continue
      }
      if (separator === ']') {
        index += 1
        return { kind: 'array', items }
      }
      throw new SyntaxError('expected array separator')
    }
    throw new SyntaxError('unterminated array')
  }

  try {
    const parsed = parseValue()
    skipWhitespace()
    return index === text.length ? parsed : null
  } catch {
    return null
  }
}

function ValueNode(props: {
  readonly node: StructuredValueNode
  readonly locale: LocalePort | undefined
}): ReactElement {
  const { node, locale } = props
  if (node.kind === 'string') {
    if (node.value.length === 0) {
      return (
        <span className="war-history-value-empty">
          {translate(locale, 'history.value.emptyString')}
        </span>
      )
    }
    return <span className="war-history-value-text">{node.value}</span>
  }
  if (node.kind === 'literal') {
    return <code className="war-history-value-literal">{node.raw}</code>
  }
  if (node.kind === 'array') {
    if (node.items.length === 0) {
      return (
        <span className="war-history-value-empty">
          {translate(locale, 'history.value.emptyArray')}
        </span>
      )
    }
    return (
      <dl className="war-history-value-list is-nested">
        {node.items.map((item, itemIndex) => (
          <div className="war-history-value-row" key={itemIndex}>
            <dt>#{itemIndex + 1}</dt>
            <dd>
              <ValueNode node={item} locale={locale} />
            </dd>
          </div>
        ))}
      </dl>
    )
  }
  if (node.entries.length === 0) {
    return (
      <span className="war-history-value-empty">
        {translate(locale, 'history.value.emptyObject')}
      </span>
    )
  }
  return (
    <dl className="war-history-value-list is-nested">
      {node.entries.map((entry, entryIndex) => (
        <div className="war-history-value-row" key={`${entryIndex}-${entry.key}`}>
          <dt>
            {entry.key.length === 0
              ? translate(locale, 'history.value.emptyKey')
              : entry.key}
          </dt>
          <dd>
            <ValueNode node={entry.value} locale={locale} />
          </dd>
        </div>
      ))}
    </dl>
  )
}

export interface StructuredArgumentsCardProps {
  readonly raw: string
  readonly locale?: LocalePort | undefined
}

/**
 * 完整待审参数卡片：合法 JSON 对象/数组渲染为可读字段控件，保留全部顺序、重复键、
 * 大整数原始字面量与字符串内容；无法解析时以只读原始文本安全退化。
 */
export function StructuredArgumentsCard(props: StructuredArgumentsCardProps): ReactElement {
  const { raw, locale } = props
  const parsed = parseStructuredJson(raw)
  return (
    <div
      className="war-history-widget-card war-history-arguments-card"
      data-war-arguments-card=""
    >
      <div className="war-history-widget-head">
        <h4 className="war-history-widget-title">
          {translate(locale, 'history.field.arguments')}
        </h4>
      </div>
      {parsed !== null && parsed.kind === 'object' ? (
        parsed.entries.length === 0 ? (
          <span className="war-history-value-empty">
            {translate(locale, 'history.value.emptyObject')}
          </span>
        ) : (
          <dl className="war-history-value-list">
            {parsed.entries.map((entry, entryIndex) => (
              <div className="war-history-value-row" key={`${entryIndex}-${entry.key}`}>
                <dt>
                  {entry.key.length === 0
                    ? translate(locale, 'history.value.emptyKey')
                    : entry.key}
                </dt>
                <dd>
                  <ValueNode node={entry.value} locale={locale} />
                </dd>
              </div>
            ))}
          </dl>
        )
      ) : parsed !== null ? (
        <div className="war-history-value-root">
          <ValueNode node={parsed} locale={locale} />
        </div>
      ) : (
        <pre className="war-history-code war-history-raw-value" tabIndex={0}>
          {raw}
        </pre>
      )}
    </div>
  )
}
