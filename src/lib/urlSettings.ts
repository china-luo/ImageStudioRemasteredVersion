import type { ApiMode, AppSettings } from '../types'
import { normalizeBaseUrl } from './devProxy'
import {
  DEFAULT_CHAT_MODEL,
  createDefaultOpenAIProfile,
  DEFAULT_IMAGES_MODEL,
  DEFAULT_RESPONSES_MODEL,
  findEquivalentApiProfile,
  mergeImportedSettings,
  normalizeSettings,
} from './apiProfiles'

const URL_SETTING_KEYS = ['settings', 'apiUrl', 'apiKey', 'codexCli', 'apiMode', 'model']

function getProfileDedupKey(
  profile: Pick<AppSettings['profiles'][number], 'provider' | 'baseUrl' | 'apiKey' | 'model' | 'apiMode'>,
) {
  return JSON.stringify([
    profile.provider,
    profile.baseUrl.trim().replace(/\/+$/, '').toLowerCase(),
    profile.apiKey.trim(),
    profile.model.trim(),
    profile.apiMode,
  ])
}

function createUrlProfileId(usedIds: Set<string>) {
  let id = `openai-url-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
  while (usedIds.has(id)) {
    id = `openai-url-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
  }
  return id
}

function pickUrlSettingsPayload(value: unknown): unknown | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  return {
    customProviders: record.customProviders,
    profiles: record.profiles,
  }
}

function getUrlSettingsPayload(searchParams: URLSearchParams): unknown | null {
  const raw = searchParams.get('settings')
  if (!raw) return null

  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && 'settings' in parsed) {
      return pickUrlSettingsPayload((parsed as { settings?: unknown }).settings ?? null)
    }
    return pickUrlSettingsPayload(parsed)
  } catch {
    return null
  }
}

function activateFirstImportedProfile(settings: AppSettings, importedSettings: unknown): AppSettings {
  if (!importedSettings || typeof importedSettings !== 'object' || Array.isArray(importedSettings)) return settings

  const record = importedSettings as Record<string, unknown>
  if (!Array.isArray(record.profiles) || record.profiles.length === 0) return settings

  const imported = normalizeSettings(
    {
      customProviders: record.customProviders,
      profiles: record.profiles,
    },
    { splitDefaultProfiles: false },
  )
  const importedProfile = imported.profiles[0]
  const activeProfile = findEquivalentApiProfile(settings, importedProfile, imported.customProviders)

  return activeProfile ? normalizeSettings({ ...settings, activeProfileId: activeProfile.id }) : settings
}

export function hasUrlSettingParams(searchParams: URLSearchParams) {
  return URL_SETTING_KEYS.some((key) => searchParams.has(key))
}

export function clearUrlSettingParams(searchParams: URLSearchParams) {
  for (const key of URL_SETTING_KEYS) searchParams.delete(key)
}

export function extractUrlSettingParams(search: string, hash: string): URLSearchParams {
  const result = new URLSearchParams()
  const searchParams = new URLSearchParams(search)
  const qIndex = hash.indexOf('?')
  const hashParams = qIndex >= 0 ? new URLSearchParams(hash.slice(qIndex + 1)) : new URLSearchParams()

  for (const key of URL_SETTING_KEYS) {
    const value = hashParams.get(key) ?? searchParams.get(key)
    if (value !== null) result.set(key, value)
  }
  return result
}

export function clearUrlSettingParamsFromUrl(location: Pick<Location, 'pathname' | 'search' | 'hash'>): string {
  const searchParams = new URLSearchParams(location.search)
  clearUrlSettingParams(searchParams)
  const nextSearch = searchParams.toString()

  let nextHash = location.hash
  const qIndex = location.hash.indexOf('?')
  if (qIndex >= 0) {
    const hashPrefix = location.hash.slice(0, qIndex)
    const hashParams = new URLSearchParams(location.hash.slice(qIndex + 1))
    clearUrlSettingParams(hashParams)
    const nextHashQuery = hashParams.toString()
    nextHash = nextHashQuery ? `${hashPrefix}?${nextHashQuery}` : hashPrefix
  }

  return `${location.pathname}${nextSearch ? `?${nextSearch}` : ''}${nextHash}`
}

export interface UrlSettingsImportSummary {
  profileCount: number
  targets: string[]
  includesApiKey: boolean
  hasCustomProviders: boolean
}

export function describeUrlSettingsImport(searchParams: URLSearchParams): UrlSettingsImportSummary | null {
  if (!hasUrlSettingParams(searchParams)) return null

  const targets = new Set<string>()
  let profileCount = 0
  let includesApiKey = false
  let hasCustomProviders = false

  const importedSettings = getUrlSettingsPayload(searchParams)
  if (importedSettings && typeof importedSettings === 'object' && !Array.isArray(importedSettings)) {
    const record = importedSettings as Record<string, unknown>
    if (Array.isArray(record.customProviders) && record.customProviders.length > 0) {
      hasCustomProviders = true
    }
    if (Array.isArray(record.profiles)) {
      for (const item of record.profiles) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue
        const profile = item as Record<string, unknown>
        profileCount += 1
        const baseUrl =
          typeof profile.baseUrl === 'string' && profile.baseUrl.trim()
            ? normalizeBaseUrl(profile.baseUrl.trim())
            : '默认地址'
        targets.add(baseUrl)
        if (typeof profile.apiKey === 'string' && profile.apiKey.trim()) {
          includesApiKey = true
        }
      }
    }
  }

  const apiUrlParam = searchParams.get('apiUrl')
  const apiKeyParam = searchParams.get('apiKey')
  const codexCliParam = searchParams.get('codexCli')
  const apiModeParam = searchParams.get('apiMode')
  const modelParam = searchParams.get('model')
  const apiMode: ApiMode | undefined =
    apiModeParam === 'images' || apiModeParam === 'responses' || apiModeParam === 'chat' ? apiModeParam : undefined
  const hasLegacyOpenAIParams =
    apiUrlParam !== null ||
    apiKeyParam !== null ||
    codexCliParam !== null ||
    apiMode !== undefined ||
    modelParam !== null

  if (hasLegacyOpenAIParams) {
    profileCount += 1
    targets.add(apiUrlParam !== null && apiUrlParam.trim() ? normalizeBaseUrl(apiUrlParam.trim()) : '默认地址')
    if (apiKeyParam !== null && apiKeyParam.trim()) includesApiKey = true
  }

  if (profileCount === 0 && !hasCustomProviders) return null
  return {
    profileCount,
    targets: [...targets],
    includesApiKey,
    hasCustomProviders,
  }
}

export function buildSettingsFromUrlParams(
  currentSettings: Partial<AppSettings> | unknown,
  searchParams: URLSearchParams,
): Partial<AppSettings> {
  const importedSettings = getUrlSettingsPayload(searchParams)
  const apiUrlParam = searchParams.get('apiUrl')
  const apiKeyParam = searchParams.get('apiKey')
  const codexCliParam = searchParams.get('codexCli')
  const apiModeParam = searchParams.get('apiMode')
  const modelParam = searchParams.get('model')
  const apiMode: ApiMode | undefined =
    apiModeParam === 'images' || apiModeParam === 'responses' || apiModeParam === 'chat' ? apiModeParam : undefined

  const hasLegacyOpenAIParams =
    apiUrlParam !== null ||
    apiKeyParam !== null ||
    codexCliParam !== null ||
    apiMode !== undefined ||
    modelParam !== null
  const settings =
    importedSettings == null
      ? normalizeSettings(currentSettings)
      : activateFirstImportedProfile(mergeImportedSettings(currentSettings, importedSettings), importedSettings)

  if (hasLegacyOpenAIParams) {
    const profileApiMode = apiMode ?? 'images'
    const profile = createDefaultOpenAIProfile({
      id: createUrlProfileId(new Set(settings.profiles.map((item) => item.id))),
      name: 'URL 参数配置',
      apiMode: profileApiMode,
      model:
        profileApiMode === 'responses'
          ? DEFAULT_RESPONSES_MODEL
          : profileApiMode === 'chat'
            ? DEFAULT_CHAT_MODEL
            : DEFAULT_IMAGES_MODEL,
    })
    if (apiUrlParam !== null) profile.baseUrl = normalizeBaseUrl(apiUrlParam.trim())
    if (apiKeyParam !== null) profile.apiKey = apiKeyParam.trim()
    if (modelParam !== null && modelParam.trim()) profile.model = modelParam.trim()
    if (codexCliParam !== null) profile.codexCli = codexCliParam.trim().toLowerCase() === 'true'
    const existingProfile = settings.profiles.find((item) => getProfileDedupKey(item) === getProfileDedupKey(profile))
    if (existingProfile) {
      return normalizeSettings({ ...settings, activeProfileId: existingProfile.id })
    }

    return normalizeSettings({
      ...settings,
      profiles: [...settings.profiles, profile],
      activeProfileId: profile.id,
    })
  }

  return importedSettings == null ? {} : settings
}
