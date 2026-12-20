/**
 * 设置页容器：读取并订阅 SettingsFormPort 快照与 ModelCatalogPort 目录，
 * 在本地持有草稿、基线与冲突状态；校验、差异与模型来源规则来自 domain/form-model。
 * 摘要视图只显示简介文本；完整视图按固定卡片顺序渲染并注入 war- 作用域样式。
 */

import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react'
import { DEFAULTS, type Settings, type SettingsField } from '../../../shared/settings.js'
import {
  validateDraft,
  type SettingsDraft,
} from '../../domain/settings-form.js'
import { groupModelOptions } from '../../domain/model-catalog.js'
import type {
  LocalePort,
  ModelCatalogPort,
  SettingsFormPort,
  SettingsFormSnapshot,
  SettingsMutationResult,
} from '../../ports.js'
import { useClientServices } from '../../services.js'
import { Button } from '../../ui/button.js'
import { StyleSheet } from '../../ui/style-sheet.js'
import { UI_STYLES } from '../../ui/styles.js'
import { errorMessage, translate } from '../../ui/translate.js'
import { useAsyncAction } from '../../ui/use-async-action.js'
import { ApprovalFields, HistoryRetentionFields } from './approval-fields.js'
import { ReviewConfigFields } from './config-fields.js'
import { EvidenceFields } from './evidence-fields.js'
import {
  applyAcceptedOperations,
  changeReviewerModel,
  changeReviewerProvider,
  normalizedDraft,
  planSave,
  reconcileServerSnapshot,
  saveButtonView,
  saveFailureMessage,
  serverDraftKey,
  validationParams,
  type SaveAttempt,
  type CatalogFailure,
  type CatalogStatus,
  type SaveStatusMessage,
} from './form-model.js'
import { ReviewerFields } from './reviewer-fields.js'
import { SETTINGS_STYLES } from './settings-styles.js'

const UNAVAILABLE_SNAPSHOT: SettingsFormSnapshot = Object.freeze({
  status: 'unavailable',
  value: null,
  revision: null,
  writable: false,
})

export interface SettingsPageProps {
  /** `summary` 只渲染简介（plugins.row.config 摘要槽）；其他值渲染完整设置页。 */
  readonly view?: string | undefined
  /** 省略时读取 ClientServices.settingsForm。 */
  readonly settingsForm?: SettingsFormPort | undefined
  /** 省略时读取 ClientServices.modelCatalog。 */
  readonly modelCatalog?: ModelCatalogPort | undefined
  /** 省略时读取 ClientServices.locale。 */
  readonly locale?: LocalePort | undefined
}

function readSettingsSnapshot(port: SettingsFormPort | undefined): SettingsFormSnapshot {
  if (port === undefined || typeof port.getSnapshot !== 'function') return UNAVAILABLE_SNAPSHOT
  try {
    const snapshot = port.getSnapshot()
    if (snapshot === null || typeof snapshot !== 'object') return UNAVAILABLE_SNAPSHOT
    return snapshot
  } catch {
    return UNAVAILABLE_SNAPSHOT
  }
}

/** 语言或字典变化时触发重渲染；卸载时退订。 */
function useLocaleSubscription(locale: LocalePort | undefined): void {
  const [, setRevision] = useState(0)
  useEffect(() => {
    if (locale === undefined || typeof locale.subscribe !== 'function') return undefined
    let active = true
    let off: (() => void) | undefined
    try {
      off = locale.subscribe(() => {
        if (active) setRevision((value) => value + 1)
      })
    } catch {
      off = undefined
    }
    return () => {
      active = false
      if (typeof off === 'function') {
        try {
          off()
        } catch {
          // 忽略宿主退订异常。
        }
      }
    }
  }, [locale])
}

export function SettingsPage(props: SettingsPageProps): ReactElement {
  const services = useClientServices()
  const locale = props.locale ?? services?.locale
  useLocaleSubscription(locale)

  if (props.view === 'summary') {
    return <p className="war-settings-summary">{translate(locale, 'settings.intro')}</p>
  }
  return (
    <SettingsFullView
      settingsForm={props.settingsForm ?? services?.settingsForm}
      modelCatalog={props.modelCatalog ?? services?.modelCatalog}
      locale={locale}
    />
  )
}

interface SettingsFullViewProps {
  readonly settingsForm: SettingsFormPort | undefined
  readonly modelCatalog: ModelCatalogPort | undefined
  readonly locale: LocalePort | undefined
}

type SaveCommand = Extract<SaveAttempt, { readonly kind: 'save' }>

function SettingsFullView({
  settingsForm: port,
  modelCatalog,
  locale,
}: SettingsFullViewProps): ReactElement {
  const baseId = useId()
  const idPrefix = `war-settings-${baseId.replace(/[^A-Za-z0-9_-]/g, '-')}`
  const [snapshot, setSnapshot] = useState<SettingsFormSnapshot>(() => readSettingsSnapshot(port))
  const initialValue =
    snapshot.status === 'ready' && snapshot.value !== null ? snapshot.value : null
  const [baseline, setBaseline] = useState<Settings>(() => initialValue ?? { ...DEFAULTS })
  const [draft, setDraft] = useState<SettingsDraft>(() => normalizedDraft(initialValue))
  const [conflict, setConflict] = useState(false)
  const [saveState, setSaveState] = useState<SaveStatusMessage | null>(null)
  const [catalogData, setCatalogData] = useState<unknown>(null)
  const [catalogStatus, setCatalogStatus] = useState<CatalogStatus>('loading')
  const [catalogFailure, setCatalogFailure] = useState<CatalogFailure | null>(null)
  const [catalogReload, setCatalogReload] = useState(0)

  const draftRef = useRef(draft)
  draftRef.current = draft
  const baselineRef = useRef(baseline)
  baselineRef.current = baseline
  const snapshotRef = useRef(snapshot)
  snapshotRef.current = snapshot
  const conflictRef = useRef(conflict)
  conflictRef.current = conflict
  const lastServerKeyRef = useRef<string | null>(
    initialValue === null ? null : serverDraftKey(initialValue),
  )
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // 订阅服务端快照；退订后迟到的通知不再写入状态。
  useEffect(() => {
    if (port === undefined || typeof port.subscribe !== 'function') return undefined
    let active = true
    const sync = (): void => {
      if (!active) return
      setSnapshot(readSettingsSnapshot(port))
    }
    let off: (() => void) | undefined
    try {
      off = port.subscribe(sync)
    } catch {
      off = undefined
    }
    sync()
    return () => {
      active = false
      if (typeof off === 'function') {
        try {
          off()
        } catch {
          // 宿主退订异常不阻断卸载清理。
        }
      }
    }
  }, [port])

  // 外部服务端值变化：无脏草稿则采用新值，脏草稿只标记冲突并保留。
  useEffect(() => {
    if (snapshot.status !== 'ready' || snapshot.value === null) return
    const next = snapshot.value
    const outcome = reconcileServerSnapshot(
      lastServerKeyRef.current,
      baselineRef.current,
      draftRef.current,
      next,
    )
    if (outcome.action === 'ignore') return
    lastServerKeyRef.current = outcome.nextKey
    if (outcome.action === 'adopt') {
      setBaseline(next)
      if (outcome.resetDraft) setDraft(normalizedDraft(next))
      setConflict(false)
      return
    }
    setConflict(true)
  }, [snapshot])

  // 模型目录加载与重试；卸载或重试后丢弃过期响应。
  useEffect(() => {
    let active = true
    setCatalogStatus('loading')
    setCatalogFailure(null)
    setCatalogData(null)
    if (modelCatalog === undefined || typeof modelCatalog.list !== 'function') {
      setCatalogStatus('error')
      setCatalogFailure({ kind: 'unavailable' })
      return () => {
        active = false
      }
    }
    let pending: Promise<unknown>
    try {
      pending = Promise.resolve(modelCatalog.list())
    } catch (error) {
      pending = Promise.reject(error)
    }
    pending.then(
      (raw) => {
        if (!active) return
        if (raw === null || typeof raw !== 'object') {
          setCatalogData(null)
          setCatalogStatus('error')
          setCatalogFailure({ kind: 'invalid' })
          return
        }
        setCatalogData(raw)
        setCatalogStatus('ready')
        setCatalogFailure(null)
      },
      (error: unknown) => {
        if (!active) return
        setCatalogData(null)
        setCatalogStatus('error')
        setCatalogFailure({ kind: 'thrown', message: errorMessage(error) })
      },
    )
    return () => {
      active = false
    }
  }, [modelCatalog, catalogReload])

  const saveAction = useAsyncAction(async (attempt: SaveCommand): Promise<void> => {
    const currentBaseline = baselineRef.current
    setSaveState(null)
    if (port === undefined) return
    const startServerKey = lastServerKeyRef.current
    let result: SettingsMutationResult
    try {
      result = await port.mutate(attempt.operations, attempt.revision)
    } catch {
      if (!mountedRef.current) return
      setSaveState(saveFailureMessage(undefined, conflictRef.current))
      return
    }
    if (!mountedRef.current) return
    if (!result.ok) {
      if (result.reason === 'conflict') setConflict(true)
      setSaveState(
        saveFailureMessage(result.reason, result.reason === 'conflict' || conflictRef.current),
      )
      return
    }
    // 成功：优先采用已经前移的新服务端快照；端口尚未反映写入时用已接受操作推进基线。
    const latest = readSettingsSnapshot(port)
    const latestReady = latest.status === 'ready' && latest.value !== null
    const latestKey = latestReady && latest.value !== null ? serverDraftKey(latest.value) : null
    if (latestReady && latest.value !== null && latestKey !== null && latestKey !== startServerKey) {
      lastServerKeyRef.current = latestKey
      setSnapshot(latest)
      setBaseline(latest.value)
      setDraft(normalizedDraft(latest.value))
      setConflict(false)
      setSaveState({ kind: 'ok', key: 'settings.saved' })
      return
    }
    const acceptedBaseline = applyAcceptedOperations(currentBaseline, attempt.operations)
    const acceptedDraft = normalizedDraft(acceptedBaseline)
    lastServerKeyRef.current = JSON.stringify(acceptedDraft)
    setBaseline(acceptedBaseline)
    setDraft(acceptedDraft)
    setConflict(false)
    setSaveState({ kind: 'ok', key: 'settings.saved' })
    if (latestReady) setSnapshot(latest)
  })

  function handleFieldChange(field: SettingsField, value: string): void {
    setDraft((previous) => ({ ...previous, [field]: value }))
    setSaveState(null)
  }

  function handleRouteModeChange(value: string): void {
    handleFieldChange('reviewerRouteMode', value)
  }

  function handleProviderChange(value: string): void {
    const groups = groupModelOptions(catalogData)
    setDraft((previous) => changeReviewerProvider(previous, value, groups))
    setSaveState(null)
  }

  function handleModelChange(value: string): void {
    const groups = groupModelOptions(catalogData)
    setDraft((previous) => changeReviewerModel(previous, value, groups))
    setSaveState(null)
  }

  function handleEffortChange(value: string): void {
    handleFieldChange('reviewerReasoningEffort', value)
  }

  function retryCatalog(): void {
    setCatalogReload((value) => value + 1)
  }

  function loadLatest(): void {
    if (saveAction.busy) return
    const live = readSettingsSnapshot(port)
    if (live.status !== 'ready' || live.value === null) {
      setSnapshot(live)
      return
    }
    const nextDraft = normalizedDraft(live.value)
    lastServerKeyRef.current = JSON.stringify(nextDraft)
    setSnapshot(live)
    setBaseline(live.value)
    setDraft(nextDraft)
    setConflict(false)
    setSaveState({ kind: 'info', key: 'settings.conflict.loaded' })
  }

  function requestSave(): void {
    if (saveAction.busy) return
    const attempt = planSave(
      snapshotRef.current,
      baselineRef.current,
      draftRef.current,
      conflictRef.current,
    )
    if (attempt.kind === 'blocked') return
    if (attempt.kind === 'invalid') {
      setSaveState({ kind: 'error', key: attempt.key, field: attempt.field })
      return
    }
    if (attempt.kind === 'noChanges') {
      setSaveState({ kind: 'info', key: 'settings.noChanges' })
      return
    }
    setSaveState(null)
    void saveAction.run(attempt)
  }

  const errors = validateDraft(draft)
  const ready = snapshot.status === 'ready' && snapshot.value !== null
  const writable = ready && snapshot.writable
  const locked = saveAction.busy || !writable
  const button = saveButtonView(writable, saveAction.busy, conflict)
  const statusText =
    saveState === null
      ? null
      : translate(locale, saveState.key, validationParams(saveState.field, saveState.key))

  let body: ReactNode
  if (snapshot.status === 'loading') {
    body = (
      <div className="war-settings-empty" role="status">
        {translate(locale, 'settings.loading')}
      </div>
    )
  } else if (!ready) {
    body = (
      <div className="war-settings-empty" role="status">
        {translate(locale, 'settings.unavailable')}
      </div>
    )
  } else {
    const cardProps = {
      draft,
      errors,
      disabled: locked,
      locale,
      idPrefix,
      onChange: handleFieldChange,
    }
    body = (
      <>
        <ReviewerFields
          draft={draft}
          errors={errors}
          disabled={locked}
          locale={locale}
          idPrefix={idPrefix}
          catalog={catalogData}
          catalogStatus={catalogStatus}
          catalogFailure={catalogFailure}
          onRouteModeChange={handleRouteModeChange}
          onProviderChange={handleProviderChange}
          onModelChange={handleModelChange}
          onEffortChange={handleEffortChange}
          onRetryCatalog={retryCatalog}
        />
        <EvidenceFields {...cardProps} />
        <ReviewConfigFields {...cardProps} />
        <ApprovalFields {...cardProps} />
        <HistoryRetentionFields {...cardProps} />
        {conflict ? (
          <div className="war-conflict" role="alert">
            <p>{translate(locale, 'settings.conflict.message')}</p>
            <Button variant="secondary" disabled={saveAction.busy} onClick={loadLatest}>
              {translate(locale, 'settings.conflict.loadLatest')}
            </Button>
          </div>
        ) : null}
        <div className="war-settings-footer">
          {statusText !== null && saveState !== null ? (
            <p
              className={`war-status war-status-${saveState.kind}`}
              role={saveState.kind === 'error' ? 'alert' : 'status'}
              aria-live={saveState.kind === 'error' ? 'assertive' : 'polite'}
            >
              {statusText}
            </p>
          ) : !writable ? (
            <p className="war-status war-status-info" role="status">
              {translate(locale, 'settings.readOnly')}
            </p>
          ) : null}
          <Button
            variant="primary"
            type="button"
            disabled={button.disabled}
            aria-busy={button.busy ? true : undefined}
            onClick={requestSave}
          >
            {translate(locale, button.labelKey)}
          </Button>
        </div>
      </>
    )
  }

  return (
    <>
      <StyleSheet css={`${UI_STYLES}\n${SETTINGS_STYLES}`} />
      <div className="war-settings">{body}</div>
    </>
  )
}
