import { DEFAULT_AMAZON_PROMPT_DRAFT } from '../../lib/amazonPrompt'
import { DEFAULT_AMAZON_MARKETPLACE_ID } from '../../lib/amazonMarketplaces'
import type { PlannerControllerSnapshot } from './useAmazonPlannerController'
import type { PlannerActionProgressMap, PromptEditorState } from './plannerHelpers'
import type { PlannerSource } from '../../lib/plannerImageRequest'

export const PLANNER_WORKSPACE_KEY = 'amazon-image-studio:planner-workspace:v1'

// Input images already belong to the persisted gallery draft. Keep this tab's
// planner separate from history, including work that has never been submitted.
export type PlannerWorkspaceDraft = Omit<PlannerControllerSnapshot, 'plannerSessions' | 'referenceImageIds'> & {
  plannedSource?: PlannerSource | null
  referenceLabels?: Record<string, string>
  slotReferenceImageIds?: Record<string, string[]>
  actionProgress: PlannerActionProgressMap
  promptOverrides: Record<string, string>
  promptEditor: PromptEditorState | null
  batchSelectedIndexes: number[]
  plannerError: string
  styleError: string
}

export function createEmptyPlannerWorkspace(): PlannerWorkspaceDraft {
  return {
    currentPlannerSessionId: null,
    draft: { ...DEFAULT_AMAZON_PROMPT_DRAFT },
    listingText: '',
    plannerPlatform: 'amazon',
    marketplaceId: DEFAULT_AMAZON_MARKETPLACE_ID,
    tiktokDesignType: 'main',
    plannerMode: 'listing',
    aPlusType: 'standard-large',
    aPlusModuleSpecsByType: {},
    resolution: '2k',
    seriesStyleGuides: { listing: '', aplus: '', tiktokMain: '', tiktokDetail: '' },
    styleCandidates: [],
    styleImages: [],
    selectedStyleIndex: null,
    styleDensityMode: 'rich',
    imagePlans: [],
    aPlusPlans: [],
    selectedPlanIndex: null,
    selectedAPlusPlanIndex: null,
    actionProgress: {},
    promptOverrides: {},
    promptEditor: null,
    batchSelectedIndexes: [],
    plannerError: '',
    styleError: '',
  }
}

export function readPlannerWorkspaceDraft(): PlannerWorkspaceDraft {
  const empty = createEmptyPlannerWorkspace()
  try {
    const stored = sessionStorage.getItem(PLANNER_WORKSPACE_KEY)
    if (!stored) return empty
    const value = JSON.parse(stored)
    if (!value || typeof value !== 'object' || Array.isArray(value)) return empty
    // Reject broken snapshots before React renders nested objects and arrays.
    for (const [key, fallback] of Object.entries(empty)) {
      const field = value[key]
      if (fallback === null) continue
      if (Array.isArray(fallback)) {
        if (!Array.isArray(field)) return empty
      } else if (typeof fallback === 'object') {
        if (!field || typeof field !== 'object' || Array.isArray(field)) return empty
        for (const [nestedKey, nestedValue] of Object.entries(fallback)) {
          if (typeof field[nestedKey] !== typeof nestedValue) return empty
        }
      } else if (typeof field !== typeof fallback) return empty
    }
    return {
      ...empty,
      ...value,
      ...(sanitizeReferenceLabels(value.referenceLabels)
        ? { referenceLabels: sanitizeReferenceLabels(value.referenceLabels) }
        : {}),
      ...(sanitizeSlotReferenceImageIds(value.slotReferenceImageIds)
        ? { slotReferenceImageIds: sanitizeSlotReferenceImageIds(value.slotReferenceImageIds) }
        : {}),
      styleImages: value.styleImages.map((image: PlannerWorkspaceDraft['styleImages'][number]) => ({
        ...image,
        // A reload cannot resume the old JavaScript request.
        ...(image.status === 'running' ? { status: 'stopped', error: '页面重新加载，风格板生成已中断，请重试。' } : {}),
      })),
    }
  } catch {
    return empty
  }
}

function sanitizeReferenceLabels(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const entries = Object.entries(value as Record<string, unknown>).filter(
    ([k, v]) => typeof k === 'string' && typeof v === 'string' && Boolean(v.trim()),
  )
  return entries.length ? (Object.fromEntries(entries) as Record<string, string>) : undefined
}

function sanitizeSlotReferenceImageIds(value: unknown): Record<string, string[]> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const entries: Array<[string, string[]]> = []
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof k !== 'string' || !Array.isArray(v)) continue
    const ids = v.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
    if (ids.length) entries.push([k, ids])
  }
  return entries.length ? Object.fromEntries(entries) : undefined
}

export function savePlannerWorkspaceDraft(draft: PlannerWorkspaceDraft): void {
  sessionStorage.setItem(
    PLANNER_WORKSPACE_KEY,
    JSON.stringify({
      ...draft,
      // Image bytes live in IndexedDB; duplicating them would exhaust storage.
      styleImages: draft.styleImages.map(({ dataUrl: _dataUrl, ...image }) => image),
    }),
  )
}
