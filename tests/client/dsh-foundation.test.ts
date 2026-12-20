// @vitest-environment jsdom
import { createElement, type ReactElement, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { createUiPort } from '../../src/client/adapters/dsh/runtime'
import type { LocalePort } from '../../src/client/ports'
import {
  ClientServicesProvider,
  useClientServices,
  type ClientServices,
} from '../../src/client/services'

afterEach(() => {
  cleanup()
})

function fakeLocale(): LocalePort {
  return {
    t: (key, params) =>
      params === undefined ? key : `${key}(${Object.keys(params).join(',')})`,
    getLanguage: () => 'en',
    subscribe: () => () => {},
  }
}

function ServicesProbe(): ReactElement {
  const services = useClientServices()
  if (services === null) {
    return createElement('span', { 'data-testid': 'probe' }, 'provider:missing')
  }
  const locale = services.locale
  const ui = services.ui
  const missing: string[] = []
  if (locale === undefined) missing.push('locale')
  if (ui === undefined) missing.push('ui')
  const text = locale?.t('probe.ready') ?? 'locale:missing'
  const hostText =
    ui === undefined ? 'ui:missing' : ui.getSnapshot().portalHost === null ? 'ui:no-host' : 'ui:host'
  return createElement(
    'span',
    { 'data-testid': 'probe' },
    `${text}|${hostText}|missing:${missing.join(',')}`,
  )
}

/** 只用注入的 UiPort 目标渲染弹层；目标缺失时原位降级，绝不自行查询 document.body。 */
function PortalProbe({ children }: { children?: ReactNode }): ReactNode {
  const services = useClientServices()
  const host = services?.ui?.getSnapshot().portalHost ?? null
  if (host === null) {
    return createElement('span', { 'data-testid': 'portal-target' }, 'inline|', children)
  }
  return createPortal(
    createElement('span', { 'data-testid': 'portal-target' }, 'portaled|', children),
    host,
  )
}

describe('ClientServices React context', () => {
  it('returns null outside a provider and lets components degrade explicitly', () => {
    render(createElement(ServicesProbe))
    expect(screen.getByTestId('probe').textContent).toBe('provider:missing')
  })

  it('provides typed services and a safe null portal host when the target is missing', () => {
    const locale = fakeLocale()
    const ui = createUiPort(undefined, { portalHost: null })
    const services: ClientServices = { locale, ui }
    render(
      createElement(ClientServicesProvider, {
        services,
        children: createElement(ServicesProbe),
      }),
    )
    expect(screen.getByTestId('probe').textContent).toBe('probe.ready|ui:no-host|missing:')
  })

  it('exposes missing ports as undefined so consumers can discriminate them', () => {
    const locale = fakeLocale()
    const { rerender } = render(
      createElement(ClientServicesProvider, {
        services: { locale },
        children: createElement(ServicesProbe),
      }),
    )
    expect(screen.getByTestId('probe').textContent).toBe('probe.ready|ui:missing|missing:ui')

    rerender(
      createElement(ClientServicesProvider, {
        services: {},
        children: createElement(ServicesProbe),
      }),
    )
    expect(screen.getByTestId('probe').textContent).toBe(
      'locale:missing|ui:missing|missing:locale,ui',
    )
  })

  it('treats an absent or null services prop like an absent provider', () => {
    const { rerender } = render(
      createElement(ClientServicesProvider, {
        children: createElement(ServicesProbe),
      }),
    )
    expect(screen.getByTestId('probe').textContent).toBe('provider:missing')

    rerender(
      createElement(ClientServicesProvider, {
        services: null,
        children: createElement(ServicesProbe),
      }),
    )
    expect(screen.getByTestId('probe').textContent).toBe('provider:missing')
  })

  it('never falls back to document.body when no DSH portal host is injected', () => {
    const byDefault = createUiPort(undefined)
    expect(byDefault.getSnapshot().portalHost).toBeNull()
    const disabled = createUiPort(undefined, { portalHost: null })
    expect(disabled.getSnapshot().portalHost).toBeNull()

    const host = document.createElement('div')
    document.body.append(host)
    const injected = createUiPort(undefined, { portalHost: host })
    expect(injected.getSnapshot().portalHost).toBe(host)
    const resolved = createUiPort(undefined, { getPortalHost: () => host })
    expect(resolved.getSnapshot().portalHost).toBe(host)

    byDefault.dispose()
    disabled.dispose()
    injected.dispose()
    resolved.dispose()
    host.remove()
  })

  it('degrades inline without a portal when the target is missing and portals into an injected host', () => {
    const missingUi = createUiPort(undefined)
    const missingView = render(
      createElement(
        ClientServicesProvider,
        { services: { ui: missingUi } },
        createElement(PortalProbe, null, 'missing-target'),
      ),
    )
    const inline = screen.getByTestId('portal-target')
    expect(inline.textContent).toBe('inline|missing-target')
    expect(inline.parentElement).not.toBe(document.body)
    missingView.unmount()
    missingUi.dispose()

    const host = document.createElement('div')
    host.setAttribute('data-testid', 'injected-host')
    document.body.append(host)
    const injectedUi = createUiPort(undefined, { portalHost: host })
    const injectedView = render(
      createElement(
        ClientServicesProvider,
        { services: { ui: injectedUi } },
        createElement(PortalProbe, null, 'injected-target'),
      ),
    )
    const portaled = screen.getByTestId('portal-target')
    expect(portaled.textContent).toBe('portaled|injected-target')
    expect(portaled.parentElement).toBe(host)
    injectedView.unmount()
    injectedUi.dispose()
    host.remove()
  })
})
