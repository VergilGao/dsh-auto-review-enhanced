import { defineConfig } from 'vitest/config'

// 默认使用 node 环境运行 Host/共享/打包测试；TSX 测试在文件顶部以
// `// @vitest-environment jsdom` 显式声明浏览器环境，避免所有测试都承担 jsdom 开销。
export default defineConfig({
  test: {
    // worker_threads 不依赖子进程管道，在受限沙箱和 CI 中行为一致。
    pool: 'threads',
    // 打包测试共享 dist/ 与 npm pack 产物；顺序执行测试文件，避免并发删除/重建或打包竞态。
    fileParallelism: false,
    environment: 'node',
    include: ['tests/**/*.test.{ts,tsx}'],
    setupFiles: ['tests/setup.ts'],
    clearMocks: true,
    restoreMocks: true,
    unstubGlobals: true,
  },
})
