import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  CONFIG_KEY,
  LOCALE_NAMESPACE,
  PACKAGE_NAME,
  PLUGIN_ROW_ID,
  PRESET_KEY,
} from '../../src/shared/identity.js'
import { DEFAULTS, SETTINGS_FIELDS, SETTINGS_LIMITS } from '../../src/shared/settings.js'

interface WorkspaceManifest {
  name?: string
  version?: string
  private?: boolean
  description?: string
  license?: string
  author?: string
  homepage?: string
  repository?: { type?: string; url?: string }
  bugs?: { url?: string }
  keywords?: string[]
  engines?: Record<string, string>
  type?: string
  exports?: unknown
  files?: unknown
  publishConfig?: unknown
  dsh?: unknown
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
}

interface BundleManifest extends WorkspaceManifest {
  exports: Record<string, string>
  files: string[]
  publishConfig: { access: string; provenance: boolean }
  dsh: {
    bundle: { patch: string }
    client: { platform: string; immediately: boolean; inject: string[] }
  }
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const distRoot = path.join(repoRoot, 'dist')
const workspace = JSON.parse(
  readFileSync(path.join(repoRoot, 'package.json'), 'utf8'),
) as WorkspaceManifest
const bundle = JSON.parse(
  readFileSync(path.join(distRoot, 'package.json'), 'utf8'),
) as BundleManifest

function readText(relative: string): string {
  const file = path.join(repoRoot, relative)
  return existsSync(file) ? readFileSync(file, 'utf8') : ''
}

function localeMeta(language: 'en' | 'zh'): Record<string, unknown> {
  const text = readText(`locale/${language}.json`)
  if (text.length === 0) return {}
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>
    const meta = parsed.meta
    return meta !== null && typeof meta === 'object' ? (meta as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

const readme = readText('README.md')
const detail = readText('docs/DETAIL.md')
const detailEnglish = readText('docs/DETAIL.en.md')
const metaTexts = (['en', 'zh'] as const).map((language) => {
  const meta = localeMeta(language)
  return [meta.title, meta.description, meta.detail]
    .filter((value): value is string => typeof value === 'string')
    .join('\n')
})

describe('private development workspace manifest', () => {
  it('stores source metadata and scripts without exposing a DSH or npm package surface', () => {
    expect(workspace.name).toBe('@vergilgao/dsh-auto-review-enhanced')
    expect(workspace.version).toBe('0.1.0')
    expect(workspace.private).toBe(true)
    expect(workspace.type).toBe('module')
    expect(workspace.license).toBe('MIT')
    expect(workspace.author).toBe('VergilGao')
    expect(workspace.homepage).toBe('https://github.com/VergilGao/dsh-auto-review-enhanced#readme')
    expect(workspace.repository).toEqual({
      type: 'git',
      url: 'https://github.com/VergilGao/dsh-auto-review-enhanced',
    })
    expect(workspace.bugs).toEqual({
      url: 'https://github.com/VergilGao/dsh-auto-review-enhanced/issues',
    })
    expect(workspace.engines?.dsh).toBe('>=0.3.0-rc.1 <0.5.0 || >=0.4.0-0 <0.5.0')
    expect(workspace.engines?.node).toBe('^24.22.3 || >=26.13.1')
    expect(workspace.exports).toBeUndefined()
    expect(workspace.files).toBeUndefined()
    expect(workspace.publishConfig).toBeUndefined()
    expect(workspace.dsh).toBeUndefined()
    expect(workspace.dependencies).toEqual({ zod: '4.6.6' })
    expect(workspace.optionalDependencies ?? {}).toEqual({})
    expect(workspace.peerDependencies).toEqual({
      '@deepseek-ai/schemastery': '~3.20.1 || ~3.21.0',
    })
    expect(workspace.devDependencies?.['@deepseek-ai/schemastery']).toBe('3.21.0')

    for (const script of ['typecheck', 'lint', 'test', 'build', 'check', 'pack:check']) {
      expect(workspace.scripts?.[script], `scripts.${script}`).toBeTruthy()
    }
    expect(workspace.scripts?.pretest).toContain('build')
    expect(workspace.scripts?.prepack).toBeUndefined()
    expect(workspace.scripts?.['pack:check']).toContain('npm run build')
    expect(workspace.scripts?.['pack:check']).toContain('node scripts/check-pack.mjs')
    expect(workspace.scripts?.check).toContain('npm run typecheck')
    expect(workspace.scripts?.check).toContain('npm run lint')
    expect(workspace.scripts?.check).toContain('npm test')
  })
})

describe('dist release manifest', () => {
  it('is the complete public package manifest derived from the workspace metadata', () => {
    expect(PACKAGE_NAME).toBe('@vergilgao/dsh-auto-review-enhanced')
    expect(PLUGIN_ROW_ID).toBe('workspace-auto-review')
    expect(PRESET_KEY).toBe('auto-review-enhanced-workspace')
    expect(LOCALE_NAMESPACE).toBe('workspaceAutoReview')
    expect(`${PACKAGE_NAME}#${PLUGIN_ROW_ID}`).toBe(CONFIG_KEY)

    expect(bundle.name).toBe(workspace.name)
    expect(bundle.version).toBe(workspace.version)
    expect(bundle.private).not.toBe(true)
    expect(bundle.description).toBe(workspace.description)
    expect(bundle.type).toBe(workspace.type)
    expect(bundle.license).toBe(workspace.license)
    expect(bundle.author).toBe(workspace.author)
    expect(bundle.homepage).toBe(workspace.homepage)
    expect(bundle.repository).toEqual(workspace.repository)
    expect(bundle.bugs).toEqual(workspace.bugs)
    expect(bundle.keywords).toEqual(workspace.keywords)
    expect(bundle.engines).toEqual({
      node: '>=22.12.0',
      dsh: '>=0.3.0-rc.1 <0.5.0 || >=0.4.0-0 <0.5.0',
    })
    expect(bundle.publishConfig).toEqual({ access: 'public', provenance: true })
    expect(bundle.dsh).toEqual({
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
    })
  })

  it('declares package-root-relative exports and the exact publish file list', () => {
    expect(bundle.exports).toEqual({
      '.': './host/index.js',
      './client': './client/index.js',
      './cordis.patch.yml': './cordis.patch.yml',
      './locale/*.json': './locale/*.json',
      './icon': './icon.svg',
    })
    expect(bundle.files).toEqual([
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
    ])
    expect(bundle.scripts).toBeUndefined()
    expect(bundle.dependencies).toEqual({ zod: '4.6.6' })
    expect(bundle.optionalDependencies).toBeUndefined()
    expect(bundle.peerDependencies).toEqual({
      '@deepseek-ai/schemastery': '~3.20.1 || ~3.21.0',
    })
    expect(bundle.devDependencies).toBeUndefined()
  })

  it('keeps cordis.patch.yml to one own row named after the scoped package', () => {
    const raw = readText('cordis.patch.yml').replaceAll('\r\n', '\n').trim()
    expect(raw).toBe(
      [
        '- insert:',
        `    - id: ${PLUGIN_ROW_ID}`,
        `      name: '${PACKAGE_NAME}'`,
        '      config: {}',
      ].join('\n'),
    )
    expect(raw).not.toMatch(/override|remove|permission|read-only|workspace-write|danger-full-access/)
  })

  it('emits the host, client, resources, localized metadata and MIT license inside dist', () => {
    for (const relative of [
      'dist/host/index.js',
      'dist/host/app/create-host.js',
      'dist/client/index.js',
      'dist/cordis.patch.yml',
      'dist/locale/en.json',
      'dist/locale/zh.json',
      'dist/icon.svg',
      'dist/docs/DETAIL.md',
      'dist/docs/DETAIL.en.md',
      'dist/README.md',
      'dist/LICENSE',
    ]) {
      const file = path.join(repoRoot, relative)
      expect(existsSync(file), relative).toBe(true)
      if (existsSync(file)) expect(statSync(file).size).toBeGreaterThan(0)
    }
    expect(readFileSync(path.join(distRoot, 'host', 'index.js'), 'utf8')).toMatch(/\bexport\s/)

    for (const language of ['en', 'zh'] as const) {
      const meta = localeMeta(language)
      expect(meta.title, `${language}.meta.title`).toBeTruthy()
      expect(meta.description, `${language}.meta.description`).toBeTruthy()
      expect(meta.detail).toBe(language === 'en' ? 'docs/DETAIL.en.md' : 'docs/DETAIL.md')
    }

    const iconFile = path.join(distRoot, 'icon.svg')
    const icon = readFileSync(iconFile, 'utf8').trim()
    expect(statSync(iconFile).size).toBeLessThanOrEqual(256 * 1024)
    expect(icon.startsWith('<svg')).toBe(true)
    expect(icon).toContain('xmlns="http://www.w3.org/2000/svg"')
    expect(icon).toContain('viewBox=')
    expect(icon.endsWith('</svg>')).toBe(true)
    expect(icon).not.toMatch(/<script|javascript:|onload=|onclick=|href=["']https?:|url\(/i)

    const license = readFileSync(path.join(distRoot, 'LICENSE'), 'utf8')
    expect(license).toContain('MIT License')
    expect(license).toContain('Copyright (c) 2026 VergilGao')
    expect(license).toContain('Permission is hereby granted, free of charge')
    expect(license).toContain('THE SOFTWARE IS PROVIDED "AS IS"')
    expect(readme.length).toBeGreaterThan(1500)
    expect(detail.length).toBeGreaterThan(500)
    expect(detailEnglish.length).toBeGreaterThan(500)
  })

  it('embeds both final locale dictionaries in the built client bundle', () => {
    const client = readFileSync(path.join(distRoot, 'client', 'index.js'), 'utf8')
    for (const copy of [
      '最近用户消息条数',
      'Recent user messages',
      '路由不完整或模型不可用时始终转人工',
      'incomplete or unavailable reviewer route always asks a human',
      '尚未找到目标记录',
      'Target record {id} is not available yet',
    ]) {
      expect(client, copy).toContain(copy)
    }
  })
})

describe('user-facing documentation', () => {
  const userTexts = [readme, detail, detailEnglish]

  it('states current facts only and never claims an unimplemented all-operations mode', () => {
    for (const text of [...userTexts, ...metaTexts]) {
      const lower = text.toLowerCase()
      for (const banned of [
        '快速原型',
        '原型',
        '旧实现',
        '旧方案',
        '迁移',
        '以前',
        '原来',
        '旧版',
        '重构',
        '废弃',
        '不再',
        '改名',
        '历史对比',
        '升级指南',
        'prototype',
        'legacy',
        'migration',
        'migrate',
        'previously',
        'old version',
        'refactor',
      ]) {
        expect(lower, `banned term: ${banned}`).not.toContain(banned)
      }
      for (const banned of [
        '所有操作模式',
        'auto-review-enhanced-everycall',
        'everycall',
        'all operations mode',
        'all-operation mode',
      ]) {
        expect(lower, `unimplemented claim: ${banned}`).not.toContain(banned)
      }
      expect(text).not.toContain('auto-review-workspace')
      expect(text).not.toContain('dsh_workspace_auto_review_history')
      expect(text).not.toContain(repoRoot)
      expect(text).not.toContain(repoRoot.replaceAll('\\', '/'))
      expect(text).not.toMatch(/[A-Za-z]:\\/)
    }
  })

  it('covers README behavior, failure semantics, privacy, limitations and current commands', () => {
    const requiredHeadings = [
      '## 功能与行为',
      '## 安装与使用',
      '## 审批结果与失败语义',
      '## 设置默认值与范围',
      '## 审批历史与隐私',
      '## 边界与限制',
      '## 开发与验证',
      '## 发布',
      '## 贡献与许可证',
    ]
    for (const heading of requiredHeadings) expect(readme, heading).toContain(heading)
    for (const phrase of [
      PACKAGE_NAME,
      '0.1.0',
      '>=0.3.0-rc.1 <0.5.0 || >=0.4.0-0 <0.5.0',
      'MIT',
      'workspace-write',
      '实际需要审批',
      '不创建子代理',
      '有界证据',
      'read',
      'glob',
      'grep',
      'structured_output',
    ]) {
      expect(readme, phrase).toContain(phrase)
    }
    for (const phrase of [
      'allowed-once',
      'rejected',
      '`ask-human`',
      '`deny`',
      'cancelled',
      '路由不完整',
      '模型不可用',
      '始终转人工',
      '失败策略',
      '历史写入',
      '完整提示词',
      '原始模型回复',
      '推理内容',
      '工具调用轨迹',
      '脱敏',
      '不替代原生权限',
      '可能误判',
      'Trusted Publishing',
      '来源证明',
      'v*',
      'vMAJOR.MINOR.PATCH',
      'latest',
      'next',
      'Copyright (c) 2026 VergilGao',
    ]) {
      expect(readme, phrase).toContain(phrase)
    }
    const devSection = readme.slice(readme.indexOf('## 开发与验证'))
    for (const command of [
      'npm run build',
      'npm run typecheck',
      'npm run lint',
      'npm test',
      'npm run check',
      'npm run pack:check',
    ]) {
      expect(devSection, command).toContain(command)
    }
    expect(readme).not.toMatch(/\((?:n|m)\)/)
  })

  it('documents npm and local git installation and warns that the repository root is not an installable bundle', () => {
    for (const text of [readme, detail, detailEnglish]) {
      expect(text).toContain('git clone https://github.com/VergilGao/dsh-auto-review-enhanced.git')
      expect(text).toContain('npm ci')
      expect(text).toContain('npm run build')
      expect(text).toContain('dist')
    }
    expect(readme).toContain('### 方式一：通过 npm 安装')
    expect(readme).toContain('### 方式二：从 GitHub 克隆后本地构建')
    expect(readme).toContain('不能将仓库根目录直接作为 DSH 插件添加')
    expect(detail).toContain('不能将仓库根目录直接作为 DSH 插件添加')
    expect(detailEnglish).toContain('Do not add the repository root as a DSH plugin')
  })

  it('lists every setting with its default and range or allowed values', () => {
    const start = readme.indexOf('## 设置默认值与范围')
    expect(start).toBeGreaterThanOrEqual(0)
    const section = readme.slice(start)
    for (const field of SETTINGS_FIELDS) {
      const row = section.split('\n').find((line) => line.startsWith(`| \`${field}\` |`))
      expect(row, `README settings row for ${field}`).toBeDefined()
      if (row === undefined) continue
      if (Object.hasOwn(SETTINGS_LIMITS, field)) {
        const limits = SETTINGS_LIMITS[field as keyof typeof SETTINGS_LIMITS]
        expect(row, `${field} default`).toContain(`| ${DEFAULTS[field]} |`)
        expect(row, `${field} range`).toContain(`${limits.min}–${limits.max}`)
      } else if (
        field === 'reviewerRouteMode' ||
        field === 'reviewerReasonLanguage' ||
        field === 'failurePolicy' ||
        field === 'reviewerDenyPolicy'
      ) {
        expect(row, `${field} default`).toContain(`| \`${DEFAULTS[field]}\` |`)
      } else {
        expect(row, `${field} default`).toContain('（空）')
      }
    }
  })

  it('states the round-limit failure, history retention and denial reason facts accurately', () => {
    for (const text of [readme, detail]) {
      expect(text).toMatch(/达到(?:只读)?调查轮次上限后再次请求执行工具/)
      expect(text).toContain('下一次写入历史时被物理清理')
      expect(text).toContain('仍可提交合法裁决')
      expect(text).not.toContain('调查轮次超限')
      expect(text).not.toContain('只读调查轮次超限')
      expect(text).not.toContain('降低上限后旧记录会被清理')
      expect(text).not.toContain('超出时删除最早的记录')
      expect(text).not.toContain('调高上限不会恢复已删除的记录')
      expect(text).not.toContain('拒绝理由写入插件日志')
      expect(text).not.toContain('写入插件日志')
      expect(text).toContain('拒绝理由保存在审批历史中，并用于审查模型自动拒绝说明')
    }
    expect(detailEnglish).toContain('after the limit has been reached')
    expect(detailEnglish).toContain('Reaching the investigation-round limit by itself is not a failure')
    expect(detailEnglish).toContain('physically pruned on the next history write')
    expect(detailEnglish).toContain(
      'Raising the limit before that write can make not-yet-pruned records visible again',
    )
    expect(detailEnglish).not.toContain('Lowering the limit permanently removes older records')
  })

  it('opens whole overview cards directly in Approvals and clears denials only after a persisted allow', () => {
    for (const text of [readme, detail]) {
      expect(text).not.toContain('概览和完整详情都能查看')
      expect(text).toContain('只有审查模型的允许成功成为 `allowed-once` 后才清除计数')
      expect(text).not.toContain('审查模型允许或窗口过期会清除计数')
      expect(text).not.toContain('审查模型给出允许，或窗口过期，会清除计数')
    }
    expect(readme).toContain('点击弹窗概览中的记录卡任意非交互区域')
    expect(detail).toContain(
      '点击卡片直接切换到会话的「审批」选项卡并定位该记录，跳过单条详情页',
    )
    expect(detailEnglish).toContain(
      "Clicking a card switches directly to the session's Approvals tab and targets that record, skipping a single-record page.",
    )
    expect(detailEnglish).toContain(
      "The counter clears only after the reviewer's allow successfully becomes `allowed-once`",
    )
  })

  it('links localized detail documents and describes preset-gated history surfaces', () => {
    expect(localeMeta('en').detail).toBe('docs/DETAIL.en.md')
    expect(localeMeta('zh').detail).toBe('docs/DETAIL.md')
    expect(detail).toContain(
      '仅当会话当前选中本插件预设时，权限控件右侧显示「审批历史」按钮，会话顶部显示「审批」视图；切换到其他权限预设后两者隐藏',
    )
    expect(detailEnglish).toContain(
      'Only while the session has this plugin preset selected, the permission control shows the Approval history button on its right and the conversation shows the Approvals view at the top; switching to another permission preset hides both',
    )
    expect(detail).not.toContain('不要求当前选中本预设')
    expect(detailEnglish).not.toContain('does not require this preset to be selected')
    expect(readme).toContain('界面、插件元数据与详情页提供简体中文和英文')
    expect(readme).not.toContain('选中本预设后，权限按钮右侧出现')
    expect(readme).toContain(
      '仅当当前会话选择「自动审查（工作区）」时，权限控件右侧显示「审批历史」入口，会话顶部显示「审批」视图；切换到其他权限预设后两者隐藏',
    )
    expect(readme).not.toContain('不要求当前选中本预设')
  })
})
