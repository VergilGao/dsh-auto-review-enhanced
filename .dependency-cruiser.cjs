/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      comment: '分层必须单向；出现循环依赖说明边界被反向穿透。',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'shared-is-pure',
      comment: 'src/shared 只依赖 shared；不得依赖任何 npm 包、Node 内置模块或其他层。',
      severity: 'error',
      from: { path: '^src/shared/' },
      to: { pathNot: '^src/shared/' },
    },
    {
      name: 'core-is-pure',
      comment: 'src/core 只依赖 core 与 shared；不依赖 DSH、React、浏览器或 Node 环境。',
      severity: 'error',
      from: { path: '^src/core/' },
      to: { pathNot: '^src/(core|shared)/' },
    },
    {
      name: 'client-domain-is-pure',
      comment: 'client/domain 只依赖 client/domain 与 shared；不得导入 React、DSH、适配器或浏览器/Node 模块。',
      severity: 'error',
      from: { path: '^src/client/domain/' },
      to: { pathNot: '^src/(client/domain|shared)/' },
    },
    {
      name: 'client-does-not-import-host-or-core',
      comment: 'Client 产物只共享 shared 契约，不把 Host 或 core 规则打进浏览器包。',
      severity: 'error',
      from: { path: '^src/client/' },
      to: { path: '^src/(host|core)/' },
    },
    {
      name: 'host-does-not-import-client',
      comment: 'Host 不依赖 Client 代码；二者只通过 shared 契约协作。',
      severity: 'error',
      from: { path: '^src/host/' },
      to: { path: '^src/client/' },
    },
    {
      name: 'dsh-only-in-adapters-and-entries',
      comment:
        'DSH 原生/私有 API 只允许出现在 host/adapters/dsh、host/index.ts、client/adapters/dsh、client/index.tsx。',
      severity: 'error',
      from: { path: '^src/(?!host/(adapters/dsh/|index\\.ts$)|client/(adapters/dsh/|index\\.tsx$))' },
      to: { path: '(^|/)@deepseek-ai/' },
    },
    {
      name: 'host-third-party-only-declared-dsh-zod-and-node-types',
      comment:
        'Host 只允许声明的运行时依赖（@deepseek-ai peer、zod）与 Node 类型，不允许 React 或测试/构建工具。',
      severity: 'error',
      from: { path: '^src/host/' },
      to: {
        dependencyTypes: ['npm', 'npm-dev', 'npm-peer', 'npm-optional', 'npm-bundled'],
        pathNot: '(^node_modules/(@deepseek-ai|@types/node|zod)/|@deepseek-ai/)',
      },
    },
    {
      name: 'host-adapters-no-app-or-entry',
      comment: 'host/adapters/dsh 位于 host/app 与入口之下，不能反向依赖组合层。',
      severity: 'error',
      from: { path: '^src/host/adapters/dsh/' },
      to: { path: '^src/host/(app/|index\\.ts$)' },
    },
    {
      name: 'host-app-no-entry',
      comment: 'host/app 不依赖入口文件 host/index.ts；入口只做装配。',
      severity: 'error',
      from: { path: '^src/host/app/' },
      to: { path: '^src/host/index\\.ts$' },
    },
    {
      name: 'client-ui-features-services-only-react-from-npm',
      comment:
        'client/domain、ports、services、ui、features 只允许从 npm 取得 React 运行时/类型；DSH 由 adapters 注入，不得引入其他第三方包。',
      severity: 'error',
      from: { path: '^src/client/(?!adapters/dsh/|index\\.tsx$)' },
      to: {
        dependencyTypes: ['npm', 'npm-dev', 'npm-peer', 'npm-optional', 'npm-bundled'],
        pathNot: '^node_modules/(react|react-dom|scheduler|@types/react|@types/react-dom)/',
      },
    },
    {
      name: 'client-adapters-and-entry-only-react-dom-and-dsh-from-npm',
      comment: 'Client adaptor 与入口除 React/ReactDOM 外只允许 DSH 基线包；不引入其他第三方运行时。',
      severity: 'error',
      from: { path: '^src/client/(adapters/dsh/|index\\.tsx$)' },
      to: {
        dependencyTypes: ['npm', 'npm-dev', 'npm-peer', 'npm-optional', 'npm-bundled'],
        pathNot: '(^node_modules/(react|react-dom|scheduler|@types/react|@types/react-dom)/|@deepseek-ai/)',
      },
    },
    {
      name: 'client-adapters-no-features-ui-or-entry',
      comment: 'DSH 适配器只依赖端口、契约与领域模型，不包含布局组件或反向依赖组合入口。',
      severity: 'error',
      from: { path: '^src/client/adapters/' },
      to: { path: '^src/client/(features/|ui/|index\\.tsx$)' },
    },
    {
      name: 'client-non-entry-no-adapters-or-entry',
      comment: 'domain/ports/services/ui/features 只面向端口与纯模型，不能直接导入 DSH adapters 或组合入口。',
      severity: 'error',
      from: { path: '^src/client/(domain/|ports\\.ts$|services\\.tsx$|ui/|features/)' },
      to: { path: '^src/client/(adapters/|index\\.tsx$)' },
    },
    {
      name: 'client-ports-no-higher-layers',
      comment: 'client/ports 只依赖 shared/domain；不依赖实现、界面、服务容器或入口。',
      severity: 'error',
      from: { path: '^src/client/ports\\.ts$' },
      to: { path: '^src/client/(adapters/|features/|ui/|services\\.tsx$|index\\.tsx$)' },
    },
    {
      name: 'client-services-no-adapters-features-or-ui',
      comment: 'services.tsx 只提供类型化上下文；适配器与界面组件由入口装配，不反向进入服务容器。',
      severity: 'error',
      from: { path: '^src/client/services\\.tsx$' },
      to: { path: '^src/client/(adapters/|features/|ui/|index\\.tsx$)' },
    },
    {
      name: 'client-ui-no-features-or-adapters',
      comment: '通用 UI 基础件不依赖具体功能，也不接触 DSH adapters。',
      severity: 'error',
      from: { path: '^src/client/ui/' },
      to: { path: '^src/client/(features/|adapters/|index\\.tsx$)' },
    },
    ...[
      ['permission-preset', '权限入口'],
      ['settings', '设置'],
      ['approvals', '审批历史'],
    ].map(([feature, label]) => ({
      name: `features-${feature}-no-cross-feature`,
      comment: `${label}功能不直接导入其他功能的内部实现；共享内容放在 client/ui、ports 或 domain。`,
      severity: 'error',
      from: { path: `^src/client/features/${feature}/` },
      to: {
        path: '^src/client/features/',
        pathNot: `^src/client/features/${feature}/`,
      },
    })),
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default'],
    },
    reporterOptions: {
      text: { highlightFocused: true },
    },
  },
}
