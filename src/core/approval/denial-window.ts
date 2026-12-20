import type { Clock } from '../ports.js'

export const CONSECUTIVE_DENIAL_LIMIT = 3
export const DENIAL_WINDOW_MS = 600_000

export interface DenialTracker {
  isOpen(sessionId: string): boolean
  recordDenial(sessionId: string): void
  clear(sessionId: string): void
  clearAll(): void
}

interface DenialWindow {
  count: number
  windowStartedAt: number
}

/**
 * 连续拒绝窗口：每个会话从第一次拒绝起计时，窗口内累计三次即打开；
 * 打开后同一窗口内的新请求由门直接转人工。allow 显式清除，过期自动清零。
 */
export function createDenialTracker({ now }: Clock): DenialTracker {
  const windows = new Map<string, DenialWindow>()

  function prune(at: number): void {
    for (const [sessionId, window] of windows) {
      // 到达窗口边界即视为过期，下一批拒绝从新的窗口重新计数。
      if (at - window.windowStartedAt >= DENIAL_WINDOW_MS) windows.delete(sessionId)
    }
  }

  return {
    isOpen(sessionId) {
      prune(now())
      const window = windows.get(sessionId)
      return window !== undefined && window.count >= CONSECUTIVE_DENIAL_LIMIT
    },
    recordDenial(sessionId) {
      const at = now()
      prune(at)
      let window = windows.get(sessionId)
      if (window === undefined) {
        window = { count: 0, windowStartedAt: at }
        windows.set(sessionId, window)
      }
      window.count += 1
    },
    clear(sessionId) {
      windows.delete(sessionId)
    },
    clearAll() {
      windows.clear()
    },
  }
}
