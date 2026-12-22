/**
 * 审查模型卡：路由来源（独立/跟随）、提供方/模型/推理强度目录、加载与重试状态。
 * 目录由 ModelCatalogPort 提供；已保存但不在目录中的值通过禁用占位项显式保留。
 */

import type { ReactElement, ReactNode } from 'react'
import type { DraftValidation, SettingsDraft } from '../../domain/settings-form.js'
import {
  groupModelOptions,
  modelCatalogView,
  type CatalogChoice,
  type SavedModelSelection,
} from '../../domain/model-catalog.js'
import type { LocalePort } from '../../ports.js'
import { Button } from '../../ui/button.js'
import { translate } from '../../ui/translate.js'
import { SelectField } from './form-fields.js'
import {
  validationText,
  type CatalogFailure,
  type CatalogStatus,
} from './form-model.js'

export interface ReviewerFieldsProps {
  readonly draft: SettingsDraft
  readonly errors: DraftValidation
  readonly disabled: boolean
  readonly locale?: LocalePort | undefined
  readonly idPrefix: string
  /** 规范化后的目录或原始宿主目录；尚未取得时为 null。 */
  readonly catalog: unknown
  readonly catalogStatus: CatalogStatus
  readonly catalogFailure: CatalogFailure | null
  readonly onRouteModeChange: (value: string) => void
  readonly onProviderChange: (value: string) => void
  readonly onModelChange: (value: string) => void
  readonly onEffortChange: (value: string) => void
  readonly onRetryCatalog: () => void
}

function unavailableSuffix(locale: LocalePort | undefined): string {
  return ` (${translate(locale, 'settings.reviewer.unavailable')})`
}

/** 提供方/模型选项名：名称与 id 不同时同时显示，避免只看品牌名无法区分。 */
function namedChoiceLabel(locale: LocalePort | undefined, choice: CatalogChoice): string {
  if (choice.unavailable) return `${choice.value}${unavailableSuffix(locale)}`
  return choice.name !== choice.value ? `${choice.name} (${choice.value})` : choice.name
}

/** 推理强度显示目录给出的名称（缺省已由 domain 回退到 id）。 */
function effortChoiceLabel(locale: LocalePort | undefined, choice: CatalogChoice): string {
  if (choice.unavailable) return `${choice.value}${unavailableSuffix(locale)}`
  return choice.name
}

function failureMessage(
  locale: LocalePort | undefined,
  failure: CatalogFailure | null,
): string {
  if (failure === null) return translate(locale, 'settings.reviewer.unavailable')
  if (failure.kind === 'thrown') return failure.message
  return translate(locale, 'settings.reviewer.unavailable')
}

export function ReviewerFields({
  draft,
  errors,
  disabled,
  locale,
  idPrefix,
  catalog,
  catalogStatus,
  catalogFailure,
  onRouteModeChange,
  onProviderChange,
  onModelChange,
  onEffortChange,
  onRetryCatalog,
}: ReviewerFieldsProps): ReactElement {
  const titleId = `${idPrefix}-reviewer-title`
  const selection: SavedModelSelection = {
    provider: draft.reviewerProvider,
    model: draft.reviewerModel,
    effort: draft.reviewerReasoningEffort,
  }
  const view = modelCatalogView(catalog, selection)
  const groups = groupModelOptions(catalog)
  const follow = draft.reviewerRouteMode === 'follow'
  const catalogReady = catalogStatus === 'ready'
  const provider = draft.reviewerProvider
  const model = draft.reviewerModel
  const effort = draft.reviewerReasoningEffort

  const providerUsable = provider !== '' && !view.providerMissing
  const selectedGroup = groups.find((group) => group.id === provider)
  const selectedModel = selectedGroup?.models.find((candidate) => candidate.id === model)
  const providerDisabled = disabled || follow || !catalogReady
  const modelDisabled = disabled || follow || !catalogReady || provider === '' || !providerUsable
  const effortDisabled = disabled || follow || !catalogReady || selectedModel === undefined

  const routeError = errors.reviewerRouteMode
  const providerErrorCode = errors.reviewerProvider
  const modelErrorCode = errors.reviewerModel
  const effortErrorCode = errors.reviewerReasoningEffort
  const pairError =
    providerErrorCode === 'settings.error.reviewerPair' ||
    modelErrorCode === 'settings.error.reviewerPair'
  const providerOwnError =
    providerErrorCode !== null && providerErrorCode !== 'settings.error.reviewerPair'
      ? validationText(locale, 'reviewerProvider', providerErrorCode)
      : null
  const modelOwnError =
    modelErrorCode !== null && modelErrorCode !== 'settings.error.reviewerPair'
      ? validationText(locale, 'reviewerModel', modelErrorCode)
      : null

  const pairErrorId = `${idPrefix}-reviewerPair-error`
  const providerErrorId = `${idPrefix}-reviewerProvider-error`
  const modelErrorId = `${idPrefix}-reviewerModel-error`
  const effortErrorId = `${idPrefix}-reviewerReasoningEffort-error`
  const providerHelpId = `${idPrefix}-reviewerProvider-help`
  const modelHelpId = `${idPrefix}-reviewerModel-help`

  const providerHelp =
    catalogReady && !view.hasProviders ? translate(locale, 'settings.reviewer.noModels') : null
  const modelHelp =
    catalogReady && !follow && provider === ''
      ? translate(locale, 'settings.reviewer.none')
      : null

  let modelOptions: ReactNode
  if (provider === '') {
    const items: ReactElement[] = [
      <option key="__no_provider" value="">
        {translate(locale, 'settings.reviewer.noProvider')}
      </option>,
    ]
    for (const choice of view.models) {
      items.push(
        <option key={`__saved_${choice.value}`} value={choice.value} disabled={choice.disabled}>
          {namedChoiceLabel(locale, choice)}
        </option>,
      )
    }
    modelOptions = items
  } else if (providerUsable) {
    const items: ReactElement[] = [
      <option key="__choose_model" value="">
        {translate(locale, 'settings.reviewer.chooseModel')}
      </option>,
    ]
    for (const choice of view.models) {
      items.push(
        <option key={choice.value} value={choice.value} disabled={choice.disabled}>
          {namedChoiceLabel(locale, choice)}
        </option>,
      )
    }
    modelOptions = items
  } else {
    const items: ReactElement[] = [
      <option key="__choose_provider" value="">
        {translate(locale, 'settings.reviewer.chooseProvider')}
      </option>,
    ]
    for (const choice of view.models) {
      items.push(
        <option key={`__saved_${choice.value}`} value={choice.value} disabled={choice.disabled}>
          {namedChoiceLabel(locale, choice)}
        </option>,
      )
    }
    modelOptions = items
  }

  let catalogNotice: ReactNode = null
  if (catalogStatus === 'loading') {
    catalogNotice = (
      <p className="war-inline-note" role="status">
        {translate(locale, 'settings.reviewer.loading')}
      </p>
    )
  } else if (catalogStatus === 'error') {
    catalogNotice = (
      <div className="war-inline-error" role="alert">
        <span>
          {translate(locale, 'settings.reviewer.loadFailed', {
            message: failureMessage(locale, catalogFailure),
          })}
        </span>{' '}
        <Button
          variant="secondary"
          className="war-settings-retry"
          disabled={disabled}
          onClick={onRetryCatalog}
        >
          {translate(locale, 'settings.reviewer.retry')}
        </Button>
      </div>
    )
  }

  return (
    <section className="war-settings-card" aria-labelledby={titleId}>
      <h3 id={titleId}>{translate(locale, 'settings.reviewer.title')}</h3>
      <p className="war-settings-desc">{translate(locale, 'settings.reviewer.description')}</p>
      {catalogNotice}
      <div className="war-settings-grid">
        <SelectField
          id={`${idPrefix}-reviewerRouteMode`}
          label={translate(locale, 'settings.reviewerRouteMode.label')}
          value={draft.reviewerRouteMode}
          disabled={disabled}
          wide
          help={follow ? translate(locale, 'settings.reviewerRouteMode.followHelp') : null}
          helpId={`${idPrefix}-reviewerRouteMode-help`}
          error={routeError === null ? null : validationText(locale, 'reviewerRouteMode', routeError)}
          errorId={`${idPrefix}-reviewerRouteMode-error`}
          onChange={onRouteModeChange}
        >
          <option value="specific">{translate(locale, 'settings.reviewerRouteMode.specific')}</option>
          <option value="follow">{translate(locale, 'settings.reviewerRouteMode.follow')}</option>
        </SelectField>

        {follow ? null : (
          <>
            <SelectField
              id={`${idPrefix}-reviewerProvider`}
              label={translate(locale, 'settings.reviewerProvider.label')}
              value={provider}
              disabled={providerDisabled}
              wide
              invalid={providerErrorCode !== null || pairError}
              help={providerHelp}
              helpId={providerHelpId}
              error={providerOwnError}
              errorId={providerErrorId}
              sharedErrorId={pairError ? pairErrorId : undefined}
              onChange={onProviderChange}
            >
              <option value="">{translate(locale, 'settings.reviewer.none')}</option>
              {view.providers.map((choice) => (
                <option key={choice.value} value={choice.value} disabled={choice.disabled}>
                  {namedChoiceLabel(locale, choice)}
                </option>
              ))}
            </SelectField>

            {pairError ? (
              <p className="war-field-error war-field-wide" id={pairErrorId} role="alert">
                {translate(locale, 'settings.error.reviewerPair')}
              </p>
            ) : null}

            <SelectField
              id={`${idPrefix}-reviewerModel`}
              label={translate(locale, 'settings.reviewerModel.label')}
              value={model}
              disabled={modelDisabled}
              invalid={modelErrorCode !== null || pairError}
              help={modelHelp}
              helpId={modelHelpId}
              error={modelOwnError}
              errorId={modelErrorId}
              sharedErrorId={pairError ? pairErrorId : undefined}
              onChange={onModelChange}
            >
              {modelOptions}
            </SelectField>

            <SelectField
              id={`${idPrefix}-reviewerReasoningEffort`}
              label={translate(locale, 'settings.reviewerReasoningEffort.label')}
              value={effort}
              disabled={effortDisabled}
              help={translate(locale, 'settings.reviewerReasoningEffort.help')}
              helpId={`${idPrefix}-reviewerReasoningEffort-help`}
              error={
                effortErrorCode === null
                  ? null
                  : validationText(locale, 'reviewerReasoningEffort', effortErrorCode)
              }
              errorId={effortErrorId}
              onChange={onEffortChange}
            >
              <option value="">
                {translate(locale, 'settings.reviewerReasoningEffort.default')}
              </option>
              {view.efforts.map((choice) => (
                <option key={choice.value} value={choice.value} disabled={choice.disabled}>
                  {effortChoiceLabel(locale, choice)}
                </option>
              ))}
            </SelectField>
          </>
        )}
      </div>
    </section>
  )
}
