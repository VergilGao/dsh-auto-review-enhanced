import { useCallback, useEffect, useRef, useState } from 'react'
import { errorMessage } from './translate.js'

export interface UseAsyncActionOptions {
  readonly formatError?: ((error: unknown) => string) | undefined
}

export interface UseAsyncActionHandle<Args extends readonly unknown[]> {
  readonly busy: boolean
  readonly error: string | null
  /** 成功执行为 true；被并发保护拦截、失败、重置或卸载后为 false。 */
  readonly run: (...args: Args) => Promise<boolean>
  readonly reset: () => void
}

/**
 * 单次异步动作状态机：
 * - 同一时刻只允许一个调用；进行中的重复点击直接返回 false，不执行动作；
 * - 卸载后不再提交状态，迟到的成功或失败结果被丢弃；
 * - reset 会使旧调用的结果失效，避免旧结果清掉新调用的忙碌状态。
 */
export function useAsyncAction<Args extends readonly unknown[]>(
  action: (...args: Args) => Promise<unknown>,
  options: UseAsyncActionOptions = {},
): UseAsyncActionHandle<Args> {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const inFlightRef = useRef(false)
  const generationRef = useRef(0)
  const actionRef = useRef(action)
  const formatErrorRef = useRef(options.formatError)
  actionRef.current = action
  formatErrorRef.current = options.formatError

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      inFlightRef.current = false
      generationRef.current += 1
    }
  }, [])

  const run = useCallback(async (...args: Args): Promise<boolean> => {
    if (!mountedRef.current || inFlightRef.current) return false
    inFlightRef.current = true
    generationRef.current += 1
    const token = generationRef.current
    setBusy(true)
    setError(null)
    try {
      await actionRef.current(...args)
      return mountedRef.current && token === generationRef.current
    } catch (caught) {
      if (mountedRef.current && token === generationRef.current) {
        let message: string
        try {
          message =
            formatErrorRef.current === undefined
              ? errorMessage(caught)
              : formatErrorRef.current(caught)
        } catch {
          message = errorMessage(caught)
        }
        setError(message)
      }
      return false
    } finally {
      if (token === generationRef.current) inFlightRef.current = false
      if (mountedRef.current && token === generationRef.current) setBusy(false)
    }
  }, [])

  const reset = useCallback((): void => {
    generationRef.current += 1
    inFlightRef.current = false
    if (!mountedRef.current) return
    setBusy(false)
    setError(null)
  }, [])

  return { busy, error, run, reset }
}
