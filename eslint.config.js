import js from '@eslint/js'
import reactHooks from 'eslint-plugin-react-hooks'
import globals from 'globals'
import tseslint from 'typescript-eslint'

const pureLayerRestrictedGlobals = [
  ['window', '纯层不得接触浏览器 window；宿主能力通过端口注入。'],
  ['self', '纯层不得接触 Worker/浏览器 self；宿主能力通过端口注入。'],
  ['globalThis', '纯层不得通过 globalThis 绕过环境边界。'],
  ['document', '纯层不得接触 DOM。'],
  ['navigator', '纯层不得接触浏览器 navigator。'],
  ['location', '纯层不得接触浏览器 location。'],
  ['history', '纯层不得接触浏览器 history。'],
  ['localStorage', '纯层不得接触浏览器存储。'],
  ['sessionStorage', '纯层不得接触浏览器存储。'],
  ['fetch', '纯层不得直接发起网络请求。'],
  ['XMLHttpRequest', '纯层不得直接发起网络请求。'],
  ['WebSocket', '纯层不得直接建立连接。'],
  ['requestAnimationFrame', '纯层不得依赖帧时钟。'],
  ['cancelAnimationFrame', '纯层不得依赖帧时钟。'],
  ['performance', '纯层不得直接读取具体时钟。'],
  ['crypto', '纯层不得直接读取具体随机源。'],
  ['process', '纯层不得读取进程环境或参数。'],
  ['Buffer', '纯层不得使用 Node Buffer。'],
  ['__dirname', '纯层不得依赖 Node 文件路径。'],
  ['__filename', '纯层不得依赖 Node 文件路径。'],
  ['require', '纯层不得使用 CommonJS require。'],
  ['module', '纯层不得使用 CommonJS module。'],
  ['exports', '纯层不得使用 CommonJS exports。'],
  ['setTimeout', '纯层不得直接依赖计时器；超时与取消由端口注入。'],
  ['clearTimeout', '纯层不得直接依赖计时器。'],
  ['setInterval', '纯层不得直接依赖计时器。'],
  ['clearInterval', '纯层不得直接依赖计时器。'],
  ['queueMicrotask', '纯层不得直接调度宿主任务队列。'],
].map(([name, message]) => ({ name, message }))

const uiLayerRestrictedGlobals = [
  ['window', '界面层不得直接访问 window；使用注入的端口与回调。'],
  ['self', '界面层不得直接访问 self；使用注入的端口与回调。'],
  ['globalThis', '界面层不得通过 globalThis 绕过端口边界。'],
].map(([name, message]) => ({ name, message }))

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'node_modules/**',
      'coverage/**',
      '.npm-cache/**',
      '.pack-check-*/**',
    ],
  },
  {
    files: ['**/*.{js,mjs}'],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.node },
    },
  },
  {
    files: ['**/*.cjs'],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
  },
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },
  {
    files: ['**/*.tsx'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  {
    // shared、core 与 client/domain 是纯层：不依赖 DSH、React、Node 或浏览器全局。
    // 依赖图边界由 .dependency-cruiser.cjs 同时强制，这里提供逐行反馈。
    files: ['src/shared/**/*.{ts,tsx}', 'src/core/**/*.{ts,tsx}', 'src/client/domain/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-globals': ['error', ...pureLayerRestrictedGlobals],
    },
  },
  {
    // 核心规则不直接读取系统时钟或随机源，必须通过注入的端口获得。
    files: ['src/core/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-properties': [
        'error',
        { object: 'Date', property: 'now', message: '核心规则通过端口获取当前时间，不直接读取系统时钟。' },
        { object: 'Math', property: 'random', message: '核心规则通过端口获取随机性，不直接调用 Math.random。' },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: "NewExpression[callee.name='Date']",
          message: '核心规则不得直接创建 Date；时间由端口注入。',
        },
        {
          selector: "CallExpression[callee.name='Date']",
          message: '核心规则不得直接读取 Date；时间由端口注入。',
        },
      ],
    },
  },
  {
    // 组件、界面基础件、端口与 services 不直接接触 window/globalThis。
    files: [
      'src/client/features/**/*.{ts,tsx}',
      'src/client/ui/**/*.{ts,tsx}',
      'src/client/services.tsx',
      'src/client/ports.ts',
    ],
    rules: {
      'no-restricted-globals': ['error', ...uiLayerRestrictedGlobals],
    },
  },
)
