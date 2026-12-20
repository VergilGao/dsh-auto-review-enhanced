import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const distDir = path.join(root, 'dist')
const bundleFiles = [
  'host',
  'client',
  'core',
  'shared',
  'cordis.patch.yml',
  'locale/*.json',
  'icon.svg',
  'docs/DETAIL.md',
  'docs/DETAIL.en.md',
  'README.md',
  'LICENSE',
]
const bundleResources = [
  'cordis.patch.yml',
  'locale/en.json',
  'locale/zh.json',
  'icon.svg',
  'docs/DETAIL.md',
  'docs/DETAIL.en.md',
  'README.md',
  'LICENSE',
]
const bundleExports = {
  '.': './host/index.js',
  './client': './client/index.js',
  './cordis.patch.yml': './cordis.patch.yml',
  './locale/*.json': './locale/*.json',
  './icon': './icon.svg',
}
const bundlePublishConfig = { access: 'public', provenance: true }
// 插件运行时只依赖 Node 22.12+；仓库开发与 CI 仍按 DSH 宿主的要求使用更严格的范围。
const bundleNodeRange = '>=22.12.0'
const bundleDsh = {
  bundle: { patch: './cordis.patch.yml' },
  client: {
    platform: 'web',
    immediately: true,
    inject: [
      '@deepseek-ai/dsh-client-ui-permission-presets',
      '@deepseek-ai/dsh-client-ui-settings',
      '@deepseek-ai/dsh-client-ui-plugin-manager',
      '@deepseek-ai/dsh-client-ui-conversation',
    ],
  },
}

function run(command, args) {
  // stdio 继承给子进程：限制性沙箱不允许管道时仍能运行，输出也直接可见。
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${path.basename(command)} 退出码 ${result.status ?? 'unknown'}`)
  }
}

function resolveEsbuildBinary() {
  const platformPackage = `@esbuild/${process.platform}-${process.arch}`
  const binaryName = process.platform === 'win32' ? 'esbuild.exe' : path.join('bin', 'esbuild')
  const candidates = []
  try {
    candidates.push(path.join(path.dirname(require.resolve(`${platformPackage}/package.json`)), binaryName))
  } catch {
    // 可选平台包可能被提升到上层 node_modules，继续尝试工作区根目录。
  }
  candidates.push(path.join(root, 'node_modules', '@esbuild', `${process.platform}-${process.arch}`, binaryName))
  const binary = candidates.find((candidate) => existsSync(candidate))
  if (binary === undefined) {
    throw new Error(`未找到 esbuild 的原生二进制（${platformPackage}）；请重新执行 npm install`)
  }
  return binary
}

function quoteSingle(value) {
  return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`
}

function buildClientBanner(packageName) {
  return [
    'window.__ModuleLoader__.load({',
    `  id: ${quoteSingle(packageName)},`,
    '  factory(require) {',
    '    var module = { exports: {} };',
    '    var exports = module.exports;',
  ].join('\n')
}

const buildClientFooter = [
  '    return module.exports.default !== undefined ? module.exports.default : module.exports;',
  '  },',
  '});',
].join('\n')

function bundleManifestFrom(manifest) {
  return {
    name: manifest.name,
    version: manifest.version,
    description: manifest.description,
    type: manifest.type,
    license: manifest.license,
    author: manifest.author,
    homepage: manifest.homepage,
    repository: manifest.repository,
    bugs: manifest.bugs,
    keywords: manifest.keywords,
    engines: { ...manifest.engines, node: bundleNodeRange },
    dependencies: manifest.dependencies,
    peerDependencies: manifest.peerDependencies,
    exports: bundleExports,
    files: bundleFiles,
    publishConfig: bundlePublishConfig,
    dsh: bundleDsh,
  }
}

try {
  const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
  if (typeof manifest.name !== 'string' || manifest.name.length === 0) {
    throw new Error('package.json 缺少有效的 name')
  }
  if (manifest.private !== true) {
    throw new Error('仓库根 package.json 必须是 private 开发工作区')
  }

  // 每次从干净的 dist 开始，避免残留文件混入发布产物。
  await rm(distDir, { recursive: true, force: true })

  // Host：tsc 保留模块结构的 ESM 输出；tsconfig.host.json 使用 NodeNext 解析并要求 .js 扩展名。
  const tscBin = require.resolve('typescript/bin/tsc')
  run(process.execPath, [tscBin, '-p', path.join(root, 'tsconfig.host.json')])

  // Client：esbuild 打包成单一浏览器脚本，外面包上 DSH 模块加载器注册外壳。
  // 通过 esbuild 原生 CLI 调用，避免 JS API 在受限环境中创建子进程管道失败。
  const clientEntry = path.join(root, 'src', 'client', 'index.tsx')
  const clientOutfile = path.join(distDir, 'client', 'index.js')
  run(resolveEsbuildBinary(), [
    clientEntry,
    '--bundle',
    '--format=cjs',
    '--platform=browser',
    '--target=es2022',
    '--jsx=automatic',
    `--outfile=${clientOutfile}`,
    '--external:react',
    '--external:react/*',
    '--external:react-dom',
    '--external:react-dom/*',
    '--define:process.env.NODE_ENV="production"',
    `--banner:js=${buildClientBanner(manifest.name)}`,
    `--footer:js=${buildClientFooter}`,
    '--charset=utf8',
    '--log-level=info',
  ])

  // dist 是唯一的本地可安装 bundle 与 npm 发布根，生成自包含的发布 manifest 与资源。
  for (const relative of bundleResources) {
    const destination = path.join(distDir, relative)
    mkdirSync(path.dirname(destination), { recursive: true })
    copyFileSync(path.join(root, relative), destination)
  }
  writeFileSync(
    path.join(distDir, 'package.json'),
    `${JSON.stringify(bundleManifestFrom(manifest), null, 2)}\n`,
  )

  const expected = [
    path.join(distDir, 'package.json'),
    path.join(distDir, 'host', 'index.js'),
    clientOutfile,
    ...bundleResources.map((relative) => path.join(distDir, relative)),
  ]
  for (const file of expected) {
    if (!existsSync(file)) throw new Error(`构建后缺少入口：${path.relative(root, file)}`)
  }
  console.log('[build] ok: dist/ release and local bundle root')
} catch (error) {
  console.error(`[build] failed: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
