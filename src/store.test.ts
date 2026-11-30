import { beforeEach, describe, expect, it, vi } from 'vitest'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { DEFAULT_PARAMS } from './types'
import {
  createDefaultFalProfile,
  createDefaultOpenAIProfile,
  DEFAULT_IMAGES_MODEL,
  DEFAULT_RESPONSES_MODEL,
  DEFAULT_SETTINGS,
  normalizeSettings,
} from './lib/apiProfiles'
import { resetSecretStoreForTests } from './lib/secretStore'
import type {
  AgentConversation,
  AmazonPlannerSession,
  GenerationProject,
  ExportData,
  StoredImage,
  StoredImageThumbnail,
  TaskRecord,
} from './types'
import { getSelectedImageMentionLabel } from './lib/promptImageMentions'
import { createGenerationProject } from './lib/generationProjects'
import * as imageDb from './lib/db'
import * as falImageApi from './lib/falAiImageApi'
import { callImageApi } from './lib/api'
import { getAllGenerationProjects, putGenerationProject, clearGenerationProjects } from './lib/db'
vi.mock('./lib/db', () => {
  const tasks = new Map<string, TaskRecord>()
  const amazonPlannerSessions = new Map<string, AmazonPlannerSession>()
  const generationProjects = new Map<string, GenerationProject>()
  const images = new Map<string, StoredImage>()
  const thumbnails = new Map<string, StoredImageThumbnail>()
  let vocDraft: import('./lib/workspaceDrafts').VocWorkspaceDraft | null = null
  let imageSeq = 0

  return {
    CURRENT_THUMBNAIL_VERSION: 2,
    clearTaskData: async () => {
      for (const store of [tasks, amazonPlannerSessions, generationProjects, images, thumbnails]) store.clear()
    },
    importTaskData: async (data: import('./lib/db').ImportedTaskData) => {
      const appendedTasks = data.tasks.filter((row) => !tasks.has(row.id))
      const appendedSessions = data.plannerSessions.filter((row) => !amazonPlannerSessions.has(row.id))
      const appendedProjects = data.projects.filter((row) => !generationProjects.has(row.id))
      const appendedImages = data.images.filter((row) => !images.has(row.id))
      for (const row of appendedTasks) tasks.set(row.id, row)
      for (const row of appendedSessions) amazonPlannerSessions.set(row.id, row)
      for (const row of appendedProjects) generationProjects.set(row.id, { ...row, revision: 1, writerId: undefined })
      for (const row of appendedImages) images.set(row.id, row)
      for (const row of data.thumbnails) if (!thumbnails.has(row.id)) thumbnails.set(row.id, row)
      return {
        tasks: appendedTasks,
        importedTasks: appendedTasks.length,
        importedSessions: appendedSessions.length,
        importedProjects: appendedProjects.length,
        imageIds: appendedImages.map((row) => row.id),
        skipped:
          data.tasks.length +
          data.plannerSessions.length +
          data.projects.length +
          data.images.length -
          appendedTasks.length -
          appendedSessions.length -
          appendedProjects.length -
          appendedImages.length,
      }
    },
    getAllGenerationProjects: async () => [...generationProjects.values()],
    putGenerationProject: async (project: GenerationProject) => {
      generationProjects.set(project.id, project)
      return project.revision + 1
    },
    clearGenerationProjects: async () => {
      generationProjects.clear()
    },
    getAllTasks: async () => [...tasks.values()],
    putTask: async (task: TaskRecord) => {
      tasks.set(task.id, task)
      return task.id
    },
    deleteTask: async (id: string) => {
      tasks.delete(id)
    },
    clearTasks: async () => {
      tasks.clear()
    },
    getAllAmazonPlannerSessions: async () => [...amazonPlannerSessions.values()],
    putAmazonPlannerSession: async (session: AmazonPlannerSession) => {
      amazonPlannerSessions.set(session.id, session)
      return session.id
    },
    deleteAmazonPlannerSession: async (id: string) => {
      amazonPlannerSessions.delete(id)
    },
    clearAmazonPlannerSessions: async () => {
      amazonPlannerSessions.clear()
    },
    getImage: async (id: string) => images.get(id),
    getImageThumbnail: async (id: string) => thumbnails.get(id),
    getStoredImageThumbnail: async (id: string) => thumbnails.get(id),
    getStoredFreshImageThumbnail: async (id: string) => thumbnails.get(id),
    getVocDraft: async () => vocDraft,
    putVocDraft: async (draft: import('./lib/workspaceDrafts').VocWorkspaceDraft) => {
      vocDraft = draft
    },
    deleteVocDraft: async () => {
      vocDraft = null
    },
    getAllImageIds: async () => [...images.keys()],
    getAllImages: async () => [...images.values()],
    putImage: async (image: StoredImage) => {
      images.set(image.id, image)
      return image.id
    },
    putImageThumbnail: async (thumbnail: StoredImageThumbnail) => {
      thumbnails.set(thumbnail.id, thumbnail)
      return thumbnail.id
    },
    deleteImage: async (id: string) => {
      images.delete(id)
      thumbnails.delete(id)
    },
    clearImages: async () => {
      images.clear()
      thumbnails.clear()
    },
    storeImage: async (dataUrl: string, source: StoredImage['source'] = 'upload') => {
      const id = `stored-image-${++imageSeq}`
      images.set(id, { id, dataUrl, source, createdAt: Date.now() })
      return id
    },
  }
})
vi.mock('./lib/api', () => ({
  callImageApi: vi.fn(async () => ({
    images: [],
    actualParams: {},
    actualParamsList: [],
    revisedPrompts: [],
  })),
}))
vi.mock('./lib/agentApi', () => ({
  callAgentConversationTitleApi: vi.fn(async () => '标题'),
  callAgentResponsesApi: vi.fn(() => new Promise(() => {})),
  callBatchImageSingle: vi.fn(async (opts: { batchItemId: string; prompt: string }) => ({
    batchItemId: opts.batchItemId,
    image: { dataUrl: 'data:image/png;base64,batch-output', revisedPrompt: opts.prompt },
    error: null,
  })),
  parseBatchImageCallArguments: vi.fn((args: string) => {
    try {
      const parsed = JSON.parse(args) as { images?: Array<{ id?: string; prompt?: string; reference_ids?: string[] }> }
      return (
        parsed.images?.map((item, index) => ({
          id: item.id || `image_${index + 1}`,
          prompt: item.prompt || '',
          reference_ids: item.reference_ids || [],
        })) ?? null
      )
    } catch {
      return null
    }
  }),
}))
import {
  clearAmazonPlannerSessions,
  clearImages,
  getAllAmazonPlannerSessions,
  putAmazonPlannerSession,
  putImage,
} from './lib/db'
import { callAgentResponsesApi, callBatchImageSingle } from './lib/agentApi'
import {
  cleanStaleAgentInputDrafts,
  clearData,
  editOutputs,
  exportData,
  getErrorToastMessage,
  getPersistedState,
  getTaskApiProfile,
  importData,
  initStore,
  markInterruptedOpenAIRunningTasks,
  mergePersistedState,
  regenerateAgentAssistantMessage,
  removeTask,
  retryTask,
  resumeTaskRecovery,
  cancelAllTaskWork,
  reuseConfig,
  submitAgentMessage,
  submitTask,
  updateTaskInStore,
  useStore,
} from './store'

const imageA = { id: 'image-a', dataUrl: 'data:image/png;base64,a' }
const imageB = { id: 'image-b', dataUrl: 'data:image/png;base64,b' }

beforeEach(() => {
  resetSecretStoreForTests()
})

function supportTask(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: 'support-task',
    prompt: 'test',
    params: { ...DEFAULT_PARAMS },
    inputImageIds: [],
    outputImages: [],
    status: 'running',
    error: null,
    createdAt: 1,
    finishedAt: null,
    elapsed: null,
    ...overrides,
  }
}

describe('local task recovery control', () => {
  it('continues the same remote task with its original account instead of submitting another generation', async () => {
    vi.useFakeTimers()
    cancelAllTaskWork()
    const original = createDefaultFalProfile({ id: 'original', apiKey: 'original-key' })
    const active = createDefaultFalProfile({ id: 'active', apiKey: 'other-key' })
    const recover = vi.spyOn(falImageApi, 'getFalQueuedImageResult').mockResolvedValue({ images: [] })
    const submitCalls = vi.mocked(callImageApi).mock.calls.length
    useStore.setState({
      settings: normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [original, active], activeProfileId: active.id }),
      tasks: [
        supportTask({
          status: 'error',
          apiProvider: 'fal',
          apiProfileId: original.id,
          falRequestId: 'same-remote',
          falEndpoint: 'original-model',
          falRecoverable: true,
          recoveryPausedReason: 'timeout',
        }),
      ],
    })
    try {
      resumeTaskRecovery('support-task')
      await vi.advanceTimersByTimeAsync(0)
      expect(recover).toHaveBeenCalledWith(
        expect.objectContaining({ id: original.id, apiKey: 'original-key' }),
        'original-model',
        'same-remote',
        expect.any(Object),
        expect.any(AbortSignal),
      )
      expect(vi.mocked(callImageApi).mock.calls).toHaveLength(submitCalls)
      expect(useStore.getState().tasks[0]).toMatchObject({
        status: 'done',
        falRequestId: 'same-remote',
        recoveryPausedReason: undefined,
      })
    } finally {
      cancelAllTaskWork()
      recover.mockRestore()
      vi.useRealTimers()
    }
  })

  it('ignores updates for a task that has already been removed', () => {
    useStore.setState({ tasks: [] })
    const before = useStore.getState().tasks
    updateTaskInStore('removed', { status: 'done' })
    expect(useStore.getState().tasks).toBe(before)
  })
})

describe('support prompt integration', () => {
  beforeEach(() => {
    useStore.setState({
      tasks: [],
      supportPromptOpen: false,
    })
  })

  it('opens when a task completion reaches ten successful images', () => {
    useStore.setState({
      tasks: [
        supportTask({
          id: 'history',
          status: 'done',
          outputImages: Array.from({ length: 9 }, (_, index) => `image-${index + 1}`),
        }),
        supportTask(),
      ],
    })

    updateTaskInStore('support-task', { status: 'done', outputImages: ['image-10'] })

    expect(useStore.getState().supportPromptOpen).toBe(true)
  })

  it('opens again at the next ten-image milestone after closing', () => {
    useStore.setState({
      supportPromptOpen: true,
    })
    useStore.getState().dismissSupportPrompt()
    expect(useStore.getState().supportPromptOpen).toBe(false)

    useStore.setState({
      tasks: [
        supportTask({
          id: 'history',
          status: 'done',
          outputImages: Array.from({ length: 19 }, (_, index) => `image-${index + 1}`),
        }),
        supportTask(),
      ],
    })

    updateTaskInStore('support-task', { status: 'done', outputImages: ['image-20'] })

    expect(useStore.getState().supportPromptOpen).toBe(true)
  })

  it('does not persist support prompt modal state', () => {
    const persisted = getPersistedState({
      ...useStore.getState(),
      supportPromptOpen: true,
    })

    expect(persisted).not.toHaveProperty('supportPromptOpen')
    expect(persisted).not.toHaveProperty('supportPromptDismissed')
  })

  it('does not persist or export plaintext API keys', () => {
    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      apiKey: 'persist-key',
      vocApiKey: 'voc-persist-key',
      profiles: [createDefaultOpenAIProfile({ apiKey: 'persist-key' })],
    })
    const persisted = getPersistedState({
      ...useStore.getState(),
      settings,
    })

    expect(persisted.settings.apiKey).toBe('')
    expect(persisted.settings).not.toHaveProperty('vocApiKey')
    expect(persisted.settings).not.toHaveProperty('vocProfileId')
    expect(persisted.settings.profiles.every((profile) => profile.apiKey === '')).toBe(true)

    const merged = mergePersistedState({ settings }, useStore.getState())
    expect(merged.settings.apiKey).toBe('persist-key')
    expect(merged.settings).not.toHaveProperty('vocApiKey')
    expect(JSON.stringify(getPersistedState(merged))).not.toContain('voc-persist-key')
    expect(getPersistedState(merged).settings.apiKey).toBe('')
  })

  it('ignores legacy VOC settings during rehydration without deleting general API profiles', () => {
    const retainedProfile = createDefaultOpenAIProfile({
      id: 'formerly-voc-profile',
      name: 'User analysis API',
      baseUrl: 'https://custom.example/v1',
      apiMode: 'chat',
      apiKey: 'retained-general-key',
    })
    const legacySettings = {
      ...DEFAULT_SETTINGS,
      profiles: [...DEFAULT_SETTINGS.profiles, retainedProfile],
      vocProfileId: retainedProfile.id,
      vocApiKey: 'ignored-legacy-voc-key',
    }
    const merged = mergePersistedState({ settings: legacySettings }, useStore.getState())
    expect(merged.settings).not.toHaveProperty('vocApiKey')
    expect(merged.settings).not.toHaveProperty('vocProfileId')
    expect(merged.settings.profiles.find((profile) => profile.id === retainedProfile.id)).toEqual(retainedProfile)
    expect(merged.settings.activeProfileId).toBe(DEFAULT_SETTINGS.activeProfileId)
    expect(merged.settings.amazonPlannerProfileId).toBe(DEFAULT_SETTINGS.amazonPlannerProfileId)
    expect(merged.settings.sopReverseProfileId).toBe(DEFAULT_SETTINGS.sopReverseProfileId)
    const persisted = getPersistedState(merged)
    expect(JSON.stringify(persisted.settings)).not.toContain('ignored-legacy-voc-key')
    expect(persisted.settings.profiles.find((profile) => profile.id === retainedProfile.id)).toMatchObject({
      id: retainedProfile.id,
      baseUrl: retainedProfile.baseUrl,
      apiKey: '',
    })
  })

  it('ignores legacy persisted open and permanent-dismissal state', () => {
    const merged = mergePersistedState({ supportPromptOpen: true, supportPromptDismissed: true }, useStore.getState())

    expect(merged.supportPromptOpen).toBe(false)
    expect(merged).not.toHaveProperty('supportPromptDismissed')
  })

  it('strips heavy VOC payload from getPersistedState while keeping productName', () => {
    const persisted = getPersistedState({
      ...useStore.getState(),
      vocDraft: {
        productName: 'Insulated Bottle',
        csvText: 'rating,body\n5,Awesome bottle',
        reviewsEnvelope: {
          meta: { source: 'csv' },
          reviews: [{ rating: 5, title: '', body: 'Awesome bottle' }],
        },
        archivedReport: 'Old report',
        error: 'Old error',
        updatedAt: 42,
      },
    })

    expect(persisted.vocDraft).toEqual({
      productName: 'Insulated Bottle',
      csvText: '',
      reviewsEnvelope: null,
      archivedReport: '',
      error: '',
      updatedAt: 42,
    })
  })

  it('does not throw when localStorage.setItem fails with QuotaExceededError', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError')
      },
      removeItem: () => {},
    })
    try {
      expect(() => useStore.getState().setPrompt('still works in memory')).not.toThrow()
      expect(useStore.getState().prompt).toBe('still works in memory')
      expect(warnSpy).toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
      warnSpy.mockRestore()
    }
  })
})

describe('error toast messages', () => {
  it('drops long error detail after the failure title', () => {
    expect(getErrorToastMessage('Agent 请求失败：接口拒绝了很长的提示词内容')).toBe('Agent 请求失败')
  })

  it('uses a generic message for long raw errors without a title', () => {
    expect(getErrorToastMessage(`invalid request ${'x'.repeat(90)}`)).toBe('操作失败，请查看详情')
  })
})

function agentConversation(overrides: Partial<AgentConversation> = {}): AgentConversation {
  return {
    id: 'conversation-a',
    title: '新对话',
    activeRoundId: null,
    createdAt: 1,
    updatedAt: 1,
    rounds: [],
    messages: [],
    ...overrides,
  }
}

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: 'task-a',
    prompt: 'prompt',
    params: { ...DEFAULT_PARAMS },
    inputImageIds: [],
    maskTargetImageId: null,
    maskImageId: null,
    outputImages: [],
    status: 'done',
    error: null,
    createdAt: 1,
    finishedAt: 2,
    elapsed: 1,
    ...overrides,
  }
}

function amazonPlannerSession(overrides: Partial<AmazonPlannerSession> = {}): AmazonPlannerSession {
  return {
    id: 'planner-session-a',
    title: 'Tumbler Listing',
    mode: 'listing',
    aPlusType: 'standard-large',
    resolution: '2k',
    listingText: 'Title: Tumbler',
    referenceImageIds: [],
    draft: {
      kind: 'main',
      productTitle: 'Tumbler',
      category: 'Kitchen',
      brand: '',
      color: '',
      material: '',
      audience: '',
      sellingPoints: '',
      packageIncludes: '',
      scene: '',
      forbidden: '',
    },
    seriesStyleGuides: {
      listing: 'Warm studio style.',
      aplus: '',
    },
    styleCandidates: [
      {
        label: '信息图',
        description: '字体、色板和标注样式',
        prompt: 'Create a style board.',
        negativePrompt: 'Chinese characters',
      },
    ],
    styleImages: [],
    selectedStyleIndex: null,
    imagePlans: [
      {
        slot: 'MAIN',
        label: '主图',
        kind: 'main',
        planMarkdown: '主图策划',
        prompt: 'Create main image.',
        negativePrompt: 'text',
      },
    ],
    aPlusPlans: [],
    selectedPlanIndex: 0,
    selectedAPlusPlanIndex: null,
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  }
}

function importFile(data: ExportData): File {
  const zipped = zipSync({ 'manifest.json': strToU8(JSON.stringify(data)) })
  const buffer = zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength)
  return { arrayBuffer: async () => buffer } as File
}

describe('mask draft lifecycle in store actions', () => {
  beforeEach(() => {
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-key' },
      prompt: 'prompt',
      inputImages: [],
      maskDraft: null,
      maskEditorImageId: null,
      params: { ...DEFAULT_PARAMS },
      pendingTaskCategory: null,
      tasks: [],
      detailTaskId: null,
      lightboxImageId: null,
      lightboxImageList: [],
      showSettings: false,
      toast: null,
      confirmDialog: null,
      showToast: vi.fn(),
      setConfirmDialog: vi.fn(),
    })
  })

  it('replaces the current draft with one output image when quick editing output', async () => {
    await putImage(imageB)
    const maskDraft = {
      targetImageId: imageA.id,
      maskDataUrl: 'data:image/png;base64,mask',
      updatedAt: 1,
    }
    useStore.setState({
      prompt: 'old prompt',
      inputImages: [imageA],
      maskDraft,
      maskEditorImageId: imageA.id,
    })

    await editOutputs(task({ outputImages: [imageB.id] }))
    const dialog = vi.mocked(useStore.getState().setConfirmDialog).mock.calls.at(-1)?.[0]
    expect(dialog?.title).toBe('编辑输出图')
    dialog?.buttons?.[0]?.action()

    const state = useStore.getState()
    expect(state.prompt).toBe('')
    expect(state.inputImages).toEqual([imageB])
    expect(state.maskDraft).toBeNull()
    expect(state.maskEditorImageId).toBeNull()
  })

  it('clears an invalid mask draft when submit cannot find the mask target image', async () => {
    useStore.setState({
      inputImages: [imageA],
      maskDraft: {
        targetImageId: 'missing-image',
        maskDataUrl: 'data:image/png;base64,mask',
        updatedAt: 1,
      },
    })

    await submitTask()

    expect(useStore.getState().maskDraft).toBeNull()
  })

  it('shows a submitted toast after creating a gallery task', async () => {
    const submitted = await submitTask()

    const state = useStore.getState()
    expect(submitted).toBe(true)
    expect(state.tasks).toHaveLength(1)
    expect(state.showToast).toHaveBeenCalledWith('任务已提交', 'success')
  })

  it.each([
    { apiMode: 'chat' as const, model: 'deepseek-v4-flash', label: 'Chat Completions' },
    { apiMode: 'responses' as const, model: DEFAULT_RESPONSES_MODEL, label: 'Responses API' },
  ])(
    'blocks gallery submit with a switch-config dialog when the active profile is $label',
    async ({ apiMode, model, label }) => {
      const plannerProfile = createDefaultOpenAIProfile({
        id: `planner-profile-${apiMode}`,
        name: 'AI策划',
        apiKey: 'planner-key',
        apiMode,
        model,
      })
      useStore.setState({
        settings: normalizeSettings({
          profiles: [plannerProfile],
          activeProfileId: plannerProfile.id,
        }),
      })

      const submitted = await submitTask()

      const state = useStore.getState()
      expect(submitted).toBe(false)
      expect(state.tasks).toHaveLength(0)
      expect(state.setConfirmDialog).toHaveBeenCalledWith(
        expect.objectContaining({
          title: '当前配置不能生图',
          confirmText: '去切换配置',
          cancelText: '取消',
          message: expect.stringContaining(label),
        }),
      )
      expect(state.setConfirmDialog).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringContaining('普通生图只支持 Images API'),
        }),
      )
    },
  )

  it('auto-selects an image profile when submitting while the planner profile is active', async () => {
    const plannerProfile = createDefaultOpenAIProfile({
      id: 'planner-profile',
      name: 'AI Planner',
      apiKey: 'planner-key',
      apiMode: 'chat',
      model: 'deepseek-v4-flash',
    })
    const imageProfile = createDefaultOpenAIProfile({
      id: 'image-profile',
      name: 'Image Generator',
      apiKey: 'image-key',
      apiMode: 'images',
      model: DEFAULT_IMAGES_MODEL,
    })
    useStore.setState({
      settings: normalizeSettings({
        profiles: [plannerProfile, imageProfile],
        activeProfileId: plannerProfile.id,
        amazonPlannerProfileId: plannerProfile.id,
      }),
    })

    const submitted = await submitTask()

    const state = useStore.getState()
    expect(submitted).toBe(true)
    expect(state.tasks[0]?.apiProfileId).toBe(imageProfile.id)
    expect(state.tasks[0]?.apiModel).toBe(DEFAULT_IMAGES_MODEL)
    expect(state.setConfirmDialog).not.toHaveBeenCalledWith(
      expect.objectContaining({
        title: '褰撳墠閰嶇疆涓嶈兘鐢熷浘',
      }),
    )
  })

  it('allows gallery submit when the active Chat Completions profile is an OpenRouter image model', async () => {
    const openRouterProfile = createDefaultOpenAIProfile({
      id: 'openrouter-image',
      name: 'OpenRouter 生图',
      apiKey: 'openrouter-key',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiMode: 'chat',
      model: 'google/gemini-2.5-flash-image',
    })
    useStore.setState({
      settings: normalizeSettings({
        profiles: [openRouterProfile],
        activeProfileId: openRouterProfile.id,
      }),
    })

    const submitted = await submitTask()

    const state = useStore.getState()
    expect(submitted).toBe(true)
    expect(state.tasks).toHaveLength(1)
    expect(state.setConfirmDialog).not.toHaveBeenCalledWith(
      expect.objectContaining({
        title: '当前配置不能生图',
      }),
    )
  })

  it('blocks retry with a switch-config dialog when the active profile is Responses API', async () => {
    const responseProfile = createDefaultOpenAIProfile({
      id: 'responses-profile',
      name: 'AI策划',
      apiKey: 'planner-key',
      apiMode: 'responses',
      model: DEFAULT_RESPONSES_MODEL,
    })
    useStore.setState({
      settings: normalizeSettings({
        profiles: [responseProfile],
        activeProfileId: responseProfile.id,
      }),
    })

    await retryTask(task())

    const state = useStore.getState()
    expect(state.tasks).toHaveLength(0)
    expect(state.setConfirmDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        title: '当前配置不能生图',
        message: expect.stringContaining('Responses API'),
      }),
    )
  })

  it('returns false when submit is blocked before creating a task', async () => {
    useStore.setState({ prompt: '' })

    const submitted = await submitTask()

    const state = useStore.getState()
    expect(submitted).toBe(false)
    expect(state.tasks).toHaveLength(0)
    expect(state.showToast).toHaveBeenCalledWith('请输入提示词', 'error')
  })

  it('stores pending Amazon Listing category when the submitted prompt still matches', async () => {
    useStore.setState({
      prompt: 'listing prompt',
      pendingTaskCategory: {
        mode: 'prompt-match',
        prompt: 'listing prompt',
        category: {
          productTitle: 'Large Folding Umbrella',
          workflow: 'amazon-listing',
          amazonSlot: 'MAIN',
        },
      },
    })

    await submitTask()

    const state = useStore.getState()
    expect(state.tasks[0]?.category).toMatchObject({
      productTitle: 'Large Folding Umbrella',
      workflow: 'amazon-listing',
      amazonSlot: 'MAIN',
    })
    expect(state.pendingTaskCategory).toBeNull()
  })

  it('stores the hidden API prompt while matching the visible prompt', async () => {
    useStore.setState({
      prompt: 'visible listing prompt',
      pendingTaskCategory: {
        mode: 'prompt-match',
        prompt: 'visible listing prompt',
        apiPrompt: 'full listing prompt with hidden style reference rule',
        category: {
          productTitle: 'Large Folding Umbrella',
          workflow: 'amazon-listing',
          amazonSlot: 'PT01',
        },
      },
    })

    await submitTask()

    const task = useStore.getState().tasks[0]
    expect(task?.prompt).toBe('full listing prompt with hidden style reference rule')
    expect(task?.category).toMatchObject({
      productTitle: 'Large Folding Umbrella',
      workflow: 'amazon-listing',
      amazonSlot: 'PT01',
    })
  })

  it('submits a hidden workbench prompt without showing it in the visible input', async () => {
    useStore.setState({
      prompt: '',
      pendingTaskCategory: {
        mode: 'prompt-match',
        prompt: '',
        apiPrompt: 'hidden listing prompt for image generation',
        category: {
          productTitle: 'Large Folding Umbrella',
          workflow: 'amazon-listing',
          amazonSlot: 'PT02',
        },
      },
    })

    await submitTask()

    const task = useStore.getState().tasks[0]
    expect(task?.prompt).toBe('hidden listing prompt for image generation')
    expect(task?.category).toMatchObject({
      productTitle: 'Large Folding Umbrella',
      workflow: 'amazon-listing',
      amazonSlot: 'PT02',
    })
    expect(useStore.getState().pendingTaskCategory).toBeNull()
  })

  it('stores pending Amazon A+ category when the submitted prompt still matches', async () => {
    useStore.setState({
      prompt: 'aplus prompt',
      pendingTaskCategory: {
        mode: 'prompt-match',
        prompt: 'aplus prompt',
        category: {
          productTitle: 'LED Desk Lamp',
          workflow: 'amazon-aplus',
          amazonSlot: 'A+S01',
          aPlusType: 'standard',
        },
      },
    })

    await submitTask()

    expect(useStore.getState().tasks[0]?.category).toMatchObject({
      productTitle: 'LED Desk Lamp',
      workflow: 'amazon-aplus',
      amazonSlot: 'A+S01',
      aPlusType: 'standard',
    })
  })

  it('appends a hidden style reference image when the submitted Amazon non-main prompt matches', async () => {
    const styleImage = { id: 'style-reference-image', dataUrl: 'data:image/png;base64,style' }
    await putImage(imageA)
    await putImage(styleImage)
    useStore.setState({
      prompt: 'listing prompt',
      inputImages: [imageA],
      pendingTaskCategory: {
        mode: 'prompt-match',
        prompt: 'listing prompt',
        category: {
          productTitle: 'Large Folding Umbrella',
          workflow: 'amazon-listing',
          amazonSlot: 'PT01',
          styleReferenceImageId: styleImage.id,
        },
      },
    })

    await submitTask()

    const task = useStore.getState().tasks[0]
    expect(task?.inputImageIds).toEqual([imageA.id, styleImage.id])
    expect(task?.category).toMatchObject({
      workflow: 'amazon-listing',
      amazonSlot: 'PT01',
      styleReferenceImageId: styleImage.id,
    })
  })

  it('does not append a hidden style reference image for an Amazon MAIN prompt', async () => {
    const styleImage = { id: 'style-reference-image', dataUrl: 'data:image/png;base64,style' }
    await putImage(imageA)
    await putImage(styleImage)
    useStore.setState({
      prompt: 'listing prompt',
      inputImages: [imageA],
      pendingTaskCategory: {
        mode: 'prompt-match',
        prompt: 'listing prompt',
        category: {
          productTitle: 'Large Folding Umbrella',
          workflow: 'amazon-listing',
          amazonSlot: 'MAIN',
          styleReferenceImageId: styleImage.id,
        },
      },
    })

    await submitTask()

    const task = useStore.getState().tasks[0]
    expect(task?.inputImageIds).toEqual([imageA.id])
    expect(task?.category).toMatchObject({
      workflow: 'amazon-listing',
      amazonSlot: 'MAIN',
    })
    expect(task?.category).not.toHaveProperty('styleReferenceImageId')
  })

  it('does not count the hidden style reference toward the 16 uploaded-reference limit', async () => {
    const styleImage = { id: 'style-reference-image', dataUrl: 'data:image/png;base64,style' }
    await putImage(styleImage)
    const inputImages = Array.from({ length: 16 }, (_, index) => ({
      id: `product-reference-${index + 1}`,
      dataUrl: `data:image/png;base64,product-${index + 1}`,
    }))
    useStore.setState({
      prompt: 'listing prompt',
      inputImages,
      pendingTaskCategory: {
        mode: 'prompt-match',
        prompt: 'listing prompt',
        category: {
          productTitle: 'Large Folding Umbrella',
          workflow: 'amazon-listing',
          amazonSlot: 'PT01',
          styleReferenceImageId: styleImage.id,
        },
      },
    })

    await submitTask()

    const task = useStore.getState().tasks[0]
    expect(task?.inputImageIds).toHaveLength(17)
    expect(task?.inputImageIds.at(-1)).toBe(styleImage.id)
  })

  it('blocks submit when uploaded product references alone exceed the limit', async () => {
    const inputImages = Array.from({ length: 17 }, (_, index) => ({
      id: `product-reference-${index + 1}`,
      dataUrl: `data:image/png;base64,product-${index + 1}`,
    }))
    useStore.setState({
      prompt: 'listing prompt',
      inputImages,
      pendingTaskCategory: null,
    })

    await submitTask()

    expect(useStore.getState().tasks).toHaveLength(0)
    expect(useStore.getState().showToast).toHaveBeenCalledWith(
      expect.stringContaining('上传参考图不能超过 16 张'),
      'error',
    )
  })

  it('does not apply stale pending category after the prompt changes', async () => {
    useStore.setState({
      prompt: 'changed prompt',
      pendingTaskCategory: {
        mode: 'prompt-match',
        prompt: 'original prompt',
        category: {
          productTitle: 'Large Folding Umbrella',
          workflow: 'amazon-listing',
          amazonSlot: 'MAIN',
        },
      },
    })

    await submitTask()

    expect(useStore.getState().tasks[0]?.category).toEqual({ workflow: 'gallery' })
  })

  it('preserves reused Listing category on the next submit even after editing the prompt', async () => {
    await reuseConfig(
      task({
        prompt: 'original listing prompt',
        category: {
          productTitle: 'Large Folding Umbrella',
          workflow: 'amazon-listing',
          amazonSlot: 'PT02',
        },
      }),
    )

    useStore.getState().setPrompt('revised listing prompt')
    await submitTask()

    const state = useStore.getState()
    expect(state.tasks[0]?.category).toMatchObject({
      productTitle: 'Large Folding Umbrella',
      workflow: 'amazon-listing',
      amazonSlot: 'PT02',
    })
    expect(state.pendingTaskCategory).toBeNull()
  })

  it('does not replace the active draft with a partial set of reused references', async () => {
    useStore.setState({ prompt: 'Current draft', inputImages: [imageA] })
    await reuseConfig(task({ prompt: 'Old prompt referring to image 1', inputImageIds: ['missing-reuse-image'] }))
    expect(useStore.getState().prompt).toBe('Current draft')
    expect(useStore.getState().inputImages).toEqual([imageA])
    expect(useStore.getState().showToast).toHaveBeenCalledWith(expect.stringContaining('参考图缺失'), 'error')
  })

  it('keeps a non-final style board in the same position when reusing a task', async () => {
    await putImage(imageA)
    await putImage(imageB)
    await reuseConfig(
      task({
        prompt: 'Input image 1 is the style board',
        inputImageIds: [imageA.id, imageB.id],
        category: { workflow: 'amazon-listing', amazonSlot: 'PT01', styleReferenceImageId: imageA.id },
      }),
    )
    expect(useStore.getState().inputImages.map(({ id }) => id)).toEqual([imageA.id, imageB.id])
  })

  it('preserves edit-output Listing category on the next submit even after entering a new prompt', async () => {
    const outputImage = { id: 'listing-output-image', dataUrl: 'data:image/png;base64,listing-output' }
    await clearImages()
    await putImage(outputImage)

    await editOutputs(
      task({
        outputImages: [outputImage.id],
        category: {
          productTitle: 'Large Folding Umbrella',
          workflow: 'amazon-listing',
          amazonSlot: 'MAIN',
        },
      }),
    )
    const dialog = vi.mocked(useStore.getState().setConfirmDialog).mock.calls.at(-1)?.[0]
    expect(dialog?.title).toBe('编辑输出图')
    dialog?.buttons?.[0]?.action()

    useStore.getState().setPrompt('edit this listing image')
    await submitTask()

    expect(useStore.getState().tasks[0]?.category).toMatchObject({
      productTitle: 'Large Folding Umbrella',
      workflow: 'amazon-listing',
      amazonSlot: 'MAIN',
    })
  })

  it('preserves reused A+ category and type on the next submit', async () => {
    await reuseConfig(
      task({
        prompt: 'original aplus prompt',
        category: {
          productTitle: 'LED Desk Lamp',
          workflow: 'amazon-aplus',
          amazonSlot: 'A+S01',
          aPlusType: 'standard',
        },
      }),
    )

    useStore.getState().setPrompt('revised aplus prompt')
    await submitTask()

    expect(useStore.getState().tasks[0]?.category).toMatchObject({
      productTitle: 'LED Desk Lamp',
      workflow: 'amazon-aplus',
      amazonSlot: 'A+S01',
      aPlusType: 'standard',
    })
  })

  it('preserves reused TikTok category on the next submit', async () => {
    await reuseConfig(
      task({
        prompt: 'original tiktok detail prompt',
        category: {
          productTitle: 'Travel Mug',
          workflow: 'tiktok-detail',
          platform: 'tiktok',
          tiktokDesignType: 'detail',
        },
      }),
    )

    useStore.getState().setPrompt('revised tiktok detail prompt')
    await submitTask()

    expect(useStore.getState().tasks[0]?.category).toMatchObject({
      productTitle: 'Travel Mug',
      workflow: 'tiktok-detail',
      platform: 'tiktok',
      tiktokDesignType: 'detail',
    })
  })

  it('replacing a stale Amazon pending category with a normal reused task submits as gallery', async () => {
    useStore.setState({
      pendingTaskCategory: {
        mode: 'next-submit',
        category: {
          productTitle: 'Large Folding Umbrella',
          workflow: 'amazon-listing',
          amazonSlot: 'MAIN',
        },
      },
    })

    await reuseConfig(
      task({
        prompt: 'regular prompt',
        category: { workflow: 'gallery' },
      }),
    )

    useStore.getState().setPrompt('changed regular prompt')
    await submitTask()

    expect(useStore.getState().tasks[0]?.category).toEqual({ workflow: 'gallery' })
  })

  it('preserves selected image mentions when replacing a mask target with an equivalent image id', () => {
    const replacement = { id: 'image-a-replacement', dataUrl: imageA.dataUrl }
    const prompt = `参考 ${getSelectedImageMentionLabel(0)} 生成`
    useStore.setState({
      prompt,
      inputImages: [imageA, imageB],
    })

    useStore.getState().setInputImages([replacement, imageB], {
      equivalentImageIds: { [imageA.id]: replacement.id },
    })

    const state = useStore.getState()
    expect(state.inputImages.map((img) => img.id)).toEqual([replacement.id, imageB.id])
    expect(state.prompt).toBe(prompt)
  })
})

describe('startup image cleanup', () => {
  it('retains images attached to tasks after the original startup snapshot', async () => {
    await imageDb.clearTasks()
    await clearImages()
    const recovered = task({ id: 'recovered', outputImages: [], status: 'error' })
    await imageDb.putTask(recovered)
    await putImage({ ...imageA, source: 'generated', createdAt: 1 })
    await putImage({ ...imageB, source: 'upload', createdAt: 1 })
    useStore.setState({ inputImages: [], galleryInputDraft: null, agentConversations: [], agentInputDrafts: {} })
    const getImageIds = vi.spyOn(imageDb, 'getAllImageIds').mockImplementationOnce(async () => {
      updateTaskInStore(recovered.id, { status: 'done', outputImages: [imageA.id] })
      return [imageA.id, imageB.id]
    })
    try {
      const initialization = initStore()
      expect(initStore()).toBe(initialization)
      await initialization
      await vi.waitFor(async () => expect(await imageDb.getImage(imageB.id)).toBeUndefined())
      expect(await imageDb.getImage(imageA.id)).toBeDefined()
    } finally {
      getImageIds.mockRestore()
      await clearImages()
      await imageDb.clearTasks()
      useStore.getState().setTasks([])
    }
  })
})

describe('interrupted OpenAI running tasks', () => {
  it('marks legacy and OpenAI running tasks as interrupted', () => {
    const now = 10_000
    const legacyRunning = task({
      id: 'legacy-running',
      status: 'running',
      createdAt: 1_000,
      finishedAt: null,
      elapsed: null,
    })
    const openAIRunning = task({
      id: 'openai-running',
      apiProvider: 'openai',
      status: 'running',
      createdAt: 2_000,
      finishedAt: null,
      elapsed: null,
    })
    const falRunning = task({
      id: 'fal-running',
      apiProvider: 'fal',
      falRequestId: 'request-id',
      falEndpoint: 'owner/model',
      status: 'running',
      createdAt: 3_000,
      finishedAt: null,
      elapsed: null,
    })
    const customAsyncRunning = task({
      id: 'custom-running',
      apiProvider: 'custom-provider',
      customTaskId: 'task-1',
      status: 'running',
      createdAt: 4_000,
      finishedAt: null,
      elapsed: null,
    })
    const doneTask = task({ id: 'done-task', apiProvider: 'openai', status: 'done' })

    const result = markInterruptedOpenAIRunningTasks(
      [legacyRunning, openAIRunning, falRunning, customAsyncRunning, doneTask],
      now,
    )

    expect(result.interruptedTasks.map((item) => item.id)).toEqual(['legacy-running', 'openai-running'])
    expect(result.tasks.find((item) => item.id === 'legacy-running')).toMatchObject({
      status: 'error',
      error: expect.stringContaining('请求中断'),
      finishedAt: now,
      elapsed: 9_000,
    })
    expect(result.tasks.find((item) => item.id === 'openai-running')).toMatchObject({
      status: 'error',
      error: expect.stringContaining('请求中断'),
      finishedAt: now,
      elapsed: 8_000,
    })
    expect(result.tasks.find((item) => item.id === 'fal-running')).toEqual(falRunning)
    expect(result.tasks.find((item) => item.id === 'custom-running')).toEqual(customAsyncRunning)
    expect(result.tasks.find((item) => item.id === 'done-task')).toEqual(doneTask)
  })
})

describe('input persistence setting', () => {
  beforeEach(() => {
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS },
      appMode: 'gallery',
      prompt: 'prompt',
      inputImages: [imageA],
      galleryInputDraft: null,
      dismissedCodexCliPrompts: [],
    })
  })

  it('persists input when restart input restore is enabled', () => {
    const persisted = getPersistedState(useStore.getState())

    expect(persisted.prompt).toBe('prompt')
    expect(persisted.inputImages).toEqual([{ id: imageA.id, dataUrl: '' }])
  })

  it('omits input when restart input restore is disabled', () => {
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, persistInputOnRestart: false } })

    const persisted = getPersistedState(useStore.getState())

    expect(persisted).not.toHaveProperty('prompt')
    expect(persisted).not.toHaveProperty('inputImages')
  })

  it('writes empty input when persisted input is cleared', () => {
    useStore.setState({ prompt: '', inputImages: [] })

    const persisted = getPersistedState(useStore.getState())

    expect(persisted.prompt).toBe('')
    expect(persisted.inputImages).toEqual([])
  })
})

describe('agent conversation creation', () => {
  beforeEach(() => {
    useStore.setState({
      agentConversations: [],
      activeAgentConversationId: null,
      agentSidebarCollapsed: false,
      agentEditingRoundId: null,
    })
  })

  it('refreshes the latest empty conversation instead of creating another one', () => {
    const olderEmpty = agentConversation({ id: 'older-empty', createdAt: 1_000, updatedAt: 1_000 })
    const latestEmpty = agentConversation({ id: 'latest-empty', createdAt: 2_000, updatedAt: 2_000 })
    const now = vi.spyOn(Date, 'now').mockReturnValue(3_000)
    useStore.setState({
      agentConversations: [olderEmpty, latestEmpty],
      activeAgentConversationId: olderEmpty.id,
      agentSidebarCollapsed: false,
      agentEditingRoundId: 'editing-round',
    })

    const id = useStore.getState().createAgentConversation()

    const state = useStore.getState()
    expect(id).toBe(latestEmpty.id)
    expect(state.activeAgentConversationId).toBe(latestEmpty.id)
    expect(state.agentConversations).toHaveLength(2)
    expect(state.agentConversations.find((item) => item.id === latestEmpty.id)).toMatchObject({
      createdAt: 3_000,
      updatedAt: 3_000,
    })
    expect(state.agentConversations.find((item) => item.id === olderEmpty.id)).toEqual(olderEmpty)
    expect(state.agentSidebarCollapsed).toBe(true)
    expect(state.agentEditingRoundId).toBeNull()
    now.mockRestore()
  })

  it('creates a new conversation when the latest conversation has messages', () => {
    const olderEmpty = agentConversation({ id: 'older-empty', createdAt: 1_000, updatedAt: 1_000 })
    const latestUsed = agentConversation({
      id: 'latest-used',
      activeRoundId: 'round-a',
      createdAt: 2_000,
      updatedAt: 2_000,
      rounds: [
        {
          id: 'round-a',
          index: 1,
          parentRoundId: null,
          userMessageId: 'message-a',
          prompt: 'prompt',
          inputImageIds: [],
          outputTaskIds: [],
          status: 'done',
          error: null,
          createdAt: 2_000,
          finishedAt: 2_000,
        },
      ],
      messages: [{ id: 'message-a', role: 'user', content: 'prompt', roundId: 'round-a', createdAt: 2_000 }],
    })
    const now = vi.spyOn(Date, 'now').mockReturnValue(3_000)
    useStore.setState({ agentConversations: [olderEmpty, latestUsed], activeAgentConversationId: latestUsed.id })

    const id = useStore.getState().createAgentConversation()

    const state = useStore.getState()
    expect(id).not.toBe(olderEmpty.id)
    expect(id).not.toBe(latestUsed.id)
    expect(state.agentConversations).toHaveLength(3)
    expect(state.agentConversations[state.agentConversations.length - 1]).toMatchObject({
      id,
      createdAt: 3_000,
      updatedAt: 3_000,
      messages: [],
      rounds: [],
    })
    expect(state.activeAgentConversationId).toBe(id)
    now.mockRestore()
  })
})

describe('data import', () => {
  beforeEach(async () => {
    await clearAmazonPlannerSessions()
    useStore.setState({
      tasks: [],
      agentConversations: [],
      activeAgentConversationId: null,
      showToast: vi.fn(),
    })
  })

  it('skips empty agent conversations when importing task data', async () => {
    const usedConversation = agentConversation({
      id: 'used-conversation',
      activeRoundId: 'round-a',
      rounds: [
        {
          id: 'round-a',
          index: 1,
          parentRoundId: null,
          userMessageId: 'message-a',
          prompt: 'prompt',
          inputImageIds: [],
          outputTaskIds: [],
          status: 'done',
          error: null,
          createdAt: 1,
          finishedAt: 2,
        },
      ],
      messages: [{ id: 'message-a', role: 'user', content: 'prompt', roundId: 'round-a', createdAt: 1 }],
    })

    const imported = await importData(
      importFile({
        version: 3,
        exportedAt: new Date(0).toISOString(),
        tasks: [],
        agentConversations: [agentConversation({ id: 'empty-conversation' }), usedConversation],
        imageFiles: {},
      }),
      { importConfig: false, importTasks: true },
    )

    const state = useStore.getState()
    expect(imported).toBe(true)
    expect(state.agentConversations.map((conversation) => conversation.id)).toEqual(['used-conversation'])
    expect(state.activeAgentConversationId).toBe('used-conversation')
  })

  it('merges imported agent conversations without replacing local conversations', async () => {
    const localConversation = agentConversation({
      id: 'local-conversation',
      title: '本地对话',
      createdAt: 1,
      updatedAt: 1,
    })
    const importedConversation = agentConversation({
      id: 'imported-conversation',
      activeRoundId: 'round-a',
      rounds: [
        {
          id: 'round-a',
          index: 1,
          parentRoundId: null,
          userMessageId: 'message-a',
          prompt: 'imported prompt',
          inputImageIds: [],
          outputTaskIds: [],
          status: 'done',
          error: null,
          createdAt: 2,
          finishedAt: 3,
        },
      ],
      messages: [{ id: 'message-a', role: 'user', content: 'imported prompt', roundId: 'round-a', createdAt: 2 }],
    })
    useStore.setState({
      agentConversations: [localConversation],
      activeAgentConversationId: localConversation.id,
    })

    const imported = await importData(
      importFile({
        version: 3,
        exportedAt: new Date(0).toISOString(),
        tasks: [],
        agentConversations: [importedConversation],
        imageFiles: {},
      }),
      { importConfig: false, importTasks: true },
    )

    const state = useStore.getState()
    expect(imported).toBe(true)
    expect(state.agentConversations.map((conversation) => conversation.id)).toEqual([
      'local-conversation',
      'imported-conversation',
    ])
    expect(state.activeAgentConversationId).toBe('local-conversation')
  })

  it('imports Amazon planner session history with task data', async () => {
    const session = amazonPlannerSession({
      id: 'imported-planner-session',
      referenceImageIds: ['image-a'],
      styleImages: [{ candidateIndex: 0, imageId: 'style-image-a' }],
      selectedStyleIndex: 0,
    })

    const imported = await importData(
      importFile({
        version: 4,
        exportedAt: new Date(0).toISOString(),
        tasks: [],
        amazonPlannerSessions: [session],
        imageFiles: {},
      }),
      { importConfig: false, importTasks: true },
    )

    expect(imported).toBe(true)
    expect(await getAllAmazonPlannerSessions()).toEqual([session])
    expect(useStore.getState().showToast).toHaveBeenCalledWith('已导入 0 条记录和 1 条策划历史', 'success')
  })
})

describe('data export and clearing', () => {
  beforeEach(async () => {
    await clearGenerationProjects()
    await clearAmazonPlannerSessions()
    await clearImages()
    useStore.setState({
      tasks: [],
      agentConversations: [],
      activeAgentConversationId: null,
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-key' },
      showToast: vi.fn(),
    })
  })

  it('exports Amazon planner session history in the backup manifest', async () => {
    const project = createGenerationProject()
    project.name = 'Saved mug project'
    project.referenceImageIds = ['image-a']
    project.workspace.promptOverrides = { 'listing:0:MAIN': 'Custom prompt' }
    project.finals = { 'slot-1': { taskId: 'task-1', imageId: 'style-image-a' } }
    await putGenerationProject(project)
    const session = amazonPlannerSession({
      id: 'exported-planner-session',
      referenceImageIds: ['image-a'],
      styleImages: [{ candidateIndex: 0, imageId: 'style-image-a' }],
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    })
    await putAmazonPlannerSession(session)
    await putImage({
      id: 'image-a',
      dataUrl: 'data:image/png;base64,YQ==',
      createdAt: 1_700_000_000_000,
      source: 'upload',
    })
    await putImage({
      id: 'style-image-a',
      dataUrl: 'data:image/png;base64,Yg==',
      createdAt: 1_700_000_000_000,
      source: 'generated',
    })

    const clickedDownloads: Array<{ download?: string; href?: string }> = []
    const anchor = {
      href: '',
      download: '',
      click: vi.fn(() => {
        clickedDownloads.push({ download: anchor.download, href: anchor.href })
      }),
    }
    vi.stubGlobal('document', {
      createElement: vi.fn(() => anchor),
    })
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:backup')
    const revokeObjectUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    await exportData({ exportConfig: false, exportTasks: true })

    expect(useStore.getState().showToast).not.toHaveBeenCalledWith(expect.stringContaining('导出失败'), 'error')
    const blob = createObjectUrl.mock.calls[0]?.[0] as Blob
    const buffer = await blob.arrayBuffer()
    const unzipped = unzipSync(new Uint8Array(buffer))
    const manifest = JSON.parse(strFromU8(unzipped['manifest.json'])) as ExportData
    expect(manifest.version).toBe(5)
    expect(manifest.amazonPlannerSessions).toEqual([session])
    expect(manifest.generationProjects).toEqual([project])
    expect(manifest.imageFiles).toHaveProperty('image-a')
    expect(manifest.imageFiles).toHaveProperty('style-image-a')
    expect(clickedDownloads[0]?.download).toContain('amazon-image-studio-backup')
    await clearGenerationProjects()
    expect(await importData({ arrayBuffer: async () => buffer } as File, { importTasks: true })).toBe(true)
    expect(await getAllGenerationProjects()).toEqual([{ ...project, revision: 1 }])

    createObjectUrl.mockRestore()
    revokeObjectUrl.mockRestore()
    vi.unstubAllGlobals()
  })

  it('keeps images referenced by planner sessions when deleting a task', async () => {
    const plannerImageId = 'planner-kept-image'
    await putAmazonPlannerSession(amazonPlannerSession({ referenceImageIds: [plannerImageId] }))
    await putImage({ id: plannerImageId, dataUrl: 'data:image/png;base64,keep', createdAt: 1, source: 'upload' })
    const deletedTask = task({ id: 'task-with-planner-image', outputImages: [plannerImageId] })
    useStore.setState({ tasks: [deletedTask] })

    await removeTask(deletedTask)

    expect(await (await import('./lib/db')).getImage(plannerImageId)).toBeDefined()
  })

  it('keeps an inactive project reference when deleting the last task that used it', async () => {
    const project = createGenerationProject()
    project.referenceImageIds = ['project-only-reference']
    await putGenerationProject(project)
    await putImage({ id: 'project-only-reference', dataUrl: 'data:image/png;base64,AQID', source: 'upload' })
    const deleted = task({ outputImages: ['project-only-reference'] })
    useStore.setState({ tasks: [deleted], inputImages: [] })
    await removeTask(deleted)
    expect(await (await import('./lib/db')).getImage('project-only-reference')).toBeDefined()
  })

  it('strips API keys from exported settings', async () => {
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        apiKey: 'export-key',
        vocApiKey: 'export-voc-key',
        profiles: [createDefaultOpenAIProfile({ apiKey: 'export-key' })],
      }),
    })
    const anchor = {
      href: '',
      download: '',
      click: vi.fn(),
    }
    vi.stubGlobal('document', {
      createElement: vi.fn(() => anchor),
    })
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:backup')
    const revokeObjectUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    await exportData({ exportConfig: true, exportTasks: false })

    const blob = createObjectUrl.mock.calls[0]?.[0] as Blob
    const buffer = await blob.arrayBuffer()
    const unzipped = unzipSync(new Uint8Array(buffer))
    const manifest = JSON.parse(strFromU8(unzipped['manifest.json'])) as ExportData
    expect(manifest.settings?.apiKey).toBe('')
    expect(manifest.settings).not.toHaveProperty('vocApiKey')
    expect(manifest.settings).not.toHaveProperty('vocProfileId')
    expect(manifest.settings?.profiles?.every((profile) => profile.apiKey === '')).toBe(true)
    expect(JSON.stringify(manifest)).not.toContain('export-key')
    expect(JSON.stringify(manifest)).not.toContain('export-voc-key')

    createObjectUrl.mockRestore()
    revokeObjectUrl.mockRestore()
    vi.unstubAllGlobals()
  })

  it('clears Amazon planner sessions when clearing task data', async () => {
    await putAmazonPlannerSession(amazonPlannerSession())

    await clearData({ clearConfig: false, clearTasks: true })

    expect(await getAllAmazonPlannerSessions()).toEqual([])
  })

  it('marks locally interrupted tasks as failed when the clear transaction rolls back', async () => {
    const running = task({ id: 'clear-rollback-local', status: 'running', error: null, outputImages: [] })
    await imageDb.putTask(running)
    useStore.getState().setTasks([running])
    const clear = vi.spyOn(imageDb, 'clearTaskData').mockRejectedValueOnce(new Error('测试回滚'))
    try {
      expect(await clearData({ clearConfig: false, clearTasks: true })).toBe(false)
      const expected = { id: running.id, status: 'error', error: '请求中断' }
      expect(useStore.getState().tasks).toMatchObject([expected])
      expect(await imageDb.getAllTasks()).toContainEqual(expect.objectContaining(expected))
    } finally {
      clear.mockRestore()
    }
  })

  it('cannot repersist a task that completes between the database clear and the UI refresh', async () => {
    const running = task({ id: 'clear-during-task-completion', status: 'running', outputImages: [] })
    await imageDb.putTask(running)
    useStore.getState().setTasks([running])
    const clear = imageDb.clearTaskData
    const duringClear = vi.spyOn(imageDb, 'clearTaskData').mockImplementationOnce(async () => {
      await clear()
      updateTaskInStore(running.id, { status: 'done', outputImages: ['late-image'] })
    })
    try {
      expect(await clearData({ clearConfig: false, clearTasks: true })).toBe(true)
      expect(useStore.getState().tasks).toEqual([])
      expect(await imageDb.getAllTasks()).toEqual([])
    } finally {
      duringClear.mockRestore()
    }
  })
})

describe('agent draft lifecycle', () => {
  const responsesProfile = createDefaultOpenAIProfile({
    id: 'openai-responses',
    apiKey: 'openai-key',
    apiMode: 'responses',
  })
  const draftState = {
    prompt: `参考 ${getSelectedImageMentionLabel(0)} 生成`,
    inputImages: [imageA],
    maskDraft: {
      targetImageId: imageA.id,
      maskDataUrl: 'data:image/png;base64,mask',
      updatedAt: 1,
    },
    maskEditorImageId: imageA.id,
    agentEditingRoundId: 'round-a',
  }

  beforeEach(() => {
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [responsesProfile],
        activeProfileId: responsesProfile.id,
      }),
      appMode: 'agent',
      agentConversations: [agentConversation({ id: 'conversation-a' }), agentConversation({ id: 'conversation-b' })],
      activeAgentConversationId: 'conversation-a',
      galleryInputDraft: null,
      agentInputDrafts: {},
      agentSidebarCollapsed: false,
      agentAssetPanelCollapsed: false,
      ...draftState,
    })
  })

  it('clears visible input but keeps the agent draft when returning to gallery mode', () => {
    useStore.getState().setAppMode('gallery')

    const state = useStore.getState()
    expect(state.appMode).toBe('gallery')
    expect(state.prompt).toBe('')
    expect(state.inputImages).toEqual([])
    expect(state.maskDraft).toBeNull()
    expect(state.maskEditorImageId).toBeNull()
    expect(state.agentEditingRoundId).toBeNull()
    expect(state.agentInputDrafts['conversation-a']).toMatchObject({
      prompt: draftState.prompt,
      inputImages: draftState.inputImages,
      maskDraft: draftState.maskDraft,
      maskEditorImageId: imageA.id,
    })
  })

  it('does not enter agent mode when requested from gallery mode', () => {
    useStore.getState().setAppMode('gallery')
    useStore.getState().setAppMode('agent')

    const state = useStore.getState()
    expect(state.appMode).toBe('gallery')
    expect(state.prompt).toBe('')
    expect(state.inputImages).toEqual([])
    expect(state.maskDraft).toBeNull()
    expect(state.maskEditorImageId).toBeNull()
    expect(state.agentEditingRoundId).toBeNull()
    expect(state.agentInputDrafts['conversation-a']).toMatchObject({
      prompt: draftState.prompt,
      inputImages: draftState.inputImages,
      maskDraft: draftState.maskDraft,
      maskEditorImageId: imageA.id,
    })
  })

  it('enters VOC mode as an independent non-agent workspace', () => {
    useStore.getState().setAppMode('voc')

    const state = useStore.getState()
    expect(state.appMode).toBe('voc')
    expect(state.prompt).toBe('')
    expect(state.inputImages).toEqual([])
    expect(state.maskDraft).toBeNull()
    expect(state.maskEditorImageId).toBeNull()
    expect(state.agentEditingRoundId).toBeNull()
    expect(state.agentInputDrafts['conversation-a']).toMatchObject({
      prompt: draftState.prompt,
      inputImages: draftState.inputImages,
      maskDraft: draftState.maskDraft,
      maskEditorImageId: imageA.id,
    })
  })

  it('persists the gallery draft while VOC mode is active', () => {
    const galleryPrompt = 'voc page gallery draft'
    useStore.setState({
      appMode: 'voc',
      prompt: galleryPrompt,
      inputImages: [imageB],
      maskDraft: null,
      maskEditorImageId: null,
    })

    const persisted = getPersistedState(useStore.getState())

    expect(persisted.appMode).toBe('voc')
    expect(persisted.prompt).toBe(galleryPrompt)
    expect(persisted.inputImages).toEqual([{ id: imageB.id, dataUrl: '' }])
  })

  it('normalizes persisted agent mode back to gallery while retaining agent drafts', () => {
    const merged = mergePersistedState(
      {
        appMode: 'agent',
        settings: normalizeSettings({
          ...DEFAULT_SETTINGS,
          persistInputOnRestart: true,
        }),
        galleryInputDraft: {
          prompt: 'gallery draft',
          inputImages: [imageB],
          maskDraft: null,
          maskEditorImageId: null,
        },
        agentConversations: [agentConversation({ id: 'conversation-a' })],
        activeAgentConversationId: 'conversation-a',
        agentInputDrafts: {
          'conversation-a': {
            prompt: 'agent draft',
            inputImages: [imageA],
            maskDraft: null,
            maskEditorImageId: null,
            updatedAt: Date.now(),
          },
        },
      },
      useStore.getState(),
    )

    expect(merged.appMode).toBe('gallery')
    expect(merged.prompt).toBe('gallery draft')
    expect(merged.inputImages).toEqual([imageB])
    expect(merged.agentInputDrafts['conversation-a']?.prompt).toBe('agent draft')
  })

  it('keeps the gallery draft when agent mode is requested', () => {
    const galleryPrompt = `画廊 ${getSelectedImageMentionLabel(0)} 草稿`
    useStore.setState({
      appMode: 'gallery',
      prompt: galleryPrompt,
      inputImages: [imageB],
      maskDraft: null,
      maskEditorImageId: null,
      galleryInputDraft: null,
      agentInputDrafts: {
        'conversation-a': {
          prompt: draftState.prompt,
          inputImages: draftState.inputImages,
          maskDraft: draftState.maskDraft,
          maskEditorImageId: imageA.id,
        },
      },
    })

    useStore.getState().setAppMode('agent')

    let state = useStore.getState()
    expect(state.appMode).toBe('gallery')
    expect(state.galleryInputDraft).toMatchObject({ prompt: galleryPrompt, inputImages: [imageB] })
    expect(state.prompt).toBe(galleryPrompt)
    expect(state.inputImages).toEqual([imageB])

    useStore.getState().setAppMode('gallery')

    state = useStore.getState()
    expect(state.appMode).toBe('gallery')
    expect(state.prompt).toBe(galleryPrompt)
    expect(state.inputImages).toEqual([imageB])
  })

  it('persists the gallery draft while agent mode is active', () => {
    const galleryPrompt = 'gallery draft'
    useStore.setState({
      appMode: 'agent',
      galleryInputDraft: {
        prompt: galleryPrompt,
        inputImages: [imageB],
        maskDraft: null,
        maskEditorImageId: null,
      },
    })

    const persisted = getPersistedState(useStore.getState())

    expect(persisted.prompt).toBe(galleryPrompt)
    expect(persisted.inputImages).toEqual([{ id: imageB.id, dataUrl: '' }])
  })

  it('clears stale mentions in the visible input when switching conversations', () => {
    useStore.getState().setActiveAgentConversationId('conversation-b')

    const state = useStore.getState()
    expect(state.activeAgentConversationId).toBe('conversation-b')
    expect(state.prompt).toBe('')
    expect(state.inputImages).toEqual([])
    expect(state.maskDraft).toBeNull()
    expect(state.maskEditorImageId).toBeNull()
    expect(state.agentEditingRoundId).toBeNull()
    expect(state.agentInputDrafts['conversation-a']?.prompt).toBe(draftState.prompt)
  })

  it('restores the previous conversation draft when switching back', () => {
    useStore.getState().setActiveAgentConversationId('conversation-b')
    useStore.getState().setActiveAgentConversationId('conversation-a')

    const state = useStore.getState()
    expect(state.activeAgentConversationId).toBe('conversation-a')
    expect(state.prompt).toBe(draftState.prompt)
    expect(state.inputImages).toEqual(draftState.inputImages)
    expect(state.maskDraft).toEqual(draftState.maskDraft)
    expect(state.maskEditorImageId).toBe(imageA.id)
    expect(state.agentEditingRoundId).toBeNull()
  })

  it('keeps the current draft when selecting the already active conversation', () => {
    useStore.getState().setActiveAgentConversationId('conversation-a')

    const state = useStore.getState()
    expect(state.prompt).toBe(draftState.prompt)
    expect(state.inputImages).toEqual(draftState.inputImages)
    expect(state.maskDraft).toEqual(draftState.maskDraft)
    expect(state.maskEditorImageId).toBe(imageA.id)
  })

  it('persists agent drafts separately from the gallery input draft', () => {
    const persisted = getPersistedState(useStore.getState())

    expect(persisted).not.toHaveProperty('prompt')
    expect(persisted.agentInputDrafts['conversation-a']).toMatchObject({
      prompt: draftState.prompt,
      inputImages: [{ id: imageA.id, dataUrl: '' }],
      maskDraft: draftState.maskDraft,
      maskEditorImageId: imageA.id,
    })
    expect(persisted.agentInputDrafts['conversation-a']?.updatedAt).toEqual(expect.any(Number))
  })

  it('removes stale agent drafts except the last active conversation', () => {
    const now = 10 * 24 * 60 * 60 * 1000
    const staleUpdatedAt = now - 3 * 24 * 60 * 60 * 1000 - 1
    const recentUpdatedAt = now - 3 * 24 * 60 * 60 * 1000
    const activeDraft = {
      prompt: 'active',
      inputImages: [],
      maskDraft: null,
      maskEditorImageId: null,
      updatedAt: staleUpdatedAt,
    }
    const staleDraft = {
      prompt: 'stale',
      inputImages: [],
      maskDraft: null,
      maskEditorImageId: null,
      updatedAt: staleUpdatedAt,
    }
    const recentDraft = {
      prompt: 'recent',
      inputImages: [],
      maskDraft: null,
      maskEditorImageId: null,
      updatedAt: recentUpdatedAt,
    }

    const cleaned = cleanStaleAgentInputDrafts(
      {
        'conversation-a': activeDraft,
        'conversation-b': staleDraft,
        'conversation-c': recentDraft,
      },
      'conversation-a',
      now,
    )

    expect(cleaned).toEqual({
      'conversation-a': activeDraft,
      'conversation-c': recentDraft,
    })
  })
})

describe('agent context for removed outputs', () => {
  beforeEach(() => {
    const profile = createDefaultOpenAIProfile({
      id: 'responses-profile',
      apiKey: 'test-key',
      apiMode: 'responses',
      model: DEFAULT_RESPONSES_MODEL,
    })
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        apiMode: 'responses',
        model: DEFAULT_RESPONSES_MODEL,
        profiles: [profile],
        activeProfileId: profile.id,
      }),
      prompt: '继续',
      inputImages: [],
      maskDraft: null,
      params: { ...DEFAULT_PARAMS },
      appMode: 'agent',
      tasks: [
        task({
          id: 'task-live',
          outputImages: ['image-live'],
          sourceMode: 'agent',
          agentRoundId: 'round-a',
          agentToolCallId: 'live-call',
        }),
      ],
      agentConversations: [
        agentConversation({
          id: 'conversation-a',
          activeRoundId: 'round-a',
          rounds: [
            {
              id: 'round-a',
              index: 1,
              parentRoundId: null,
              userMessageId: 'user-a',
              assistantMessageId: 'assistant-a',
              prompt: '画两张图',
              inputImageIds: [],
              outputTaskIds: ['task-deleted', 'task-live'],
              responseOutput: [
                { type: 'message', content: [{ type: 'output_text', text: '已生成两张图。' }] },
                { type: 'image_generation_call', id: 'deleted-call', result: 'deleted-base64' },
                { type: 'image_generation_call', id: 'live-call', result: 'live-base64' },
              ],
              status: 'done',
              error: null,
              createdAt: 1,
              finishedAt: 2,
            },
          ],
          messages: [
            { id: 'user-a', role: 'user', content: '画两张图', roundId: 'round-a', createdAt: 1 },
            {
              id: 'assistant-a',
              role: 'assistant',
              content: '已生成两张图。',
              roundId: 'round-a',
              outputTaskIds: ['task-deleted', 'task-live'],
              createdAt: 2,
            },
          ],
        }),
      ],
      activeAgentConversationId: 'conversation-a',
      agentEditingRoundId: null,
      showToast: vi.fn(),
    })
    vi.mocked(callAgentResponsesApi).mockClear()
    vi.mocked(callAgentResponsesApi).mockResolvedValue({
      text: 'ok',
      images: [],
      outputItems: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }],
      responseId: 'response-b',
    })
  })

  it('does not send removed image_generation results back to the model', async () => {
    await submitAgentMessage()
    await new Promise((resolve) => setTimeout(resolve, 0))

    const input = vi.mocked(callAgentResponsesApi).mock.calls[0][0].input
    const serializedInput = JSON.stringify(input)
    expect(serializedInput).not.toContain('deleted-base64')
    expect(serializedInput).toContain('live-base64')
    expect(serializedInput).not.toContain('Generated image removed')
    expect(serializedInput).toContain('removed_ref')
    expect(serializedInput).toContain('round-1-image-1')
    expect(serializedInput).toContain('round-1-image-2')
  })

  it('scrubs stored agent response payloads when deleting an output task', async () => {
    const rawResponsePayload = JSON.stringify(
      {
        output: [
          { type: 'message', content: [{ type: 'output_text', text: '已生成两张图。' }] },
          { type: 'image_generation_call', id: 'deleted-call', result: 'deleted-base64' },
          { type: 'image_generation_call', id: 'live-call', result: 'live-base64' },
        ],
      },
      null,
      2,
    )
    const deletedTask = task({
      id: 'task-deleted',
      outputImages: ['image-deleted'],
      rawResponsePayload,
      sourceMode: 'agent',
      agentRoundId: 'round-a',
      agentToolCallId: 'deleted-call',
    })
    const liveTask = task({
      id: 'task-live',
      outputImages: ['image-live'],
      rawResponsePayload,
      sourceMode: 'agent',
      agentRoundId: 'round-a',
      agentToolCallId: 'live-call',
    })
    useStore.setState((state) => ({
      tasks: [deletedTask, liveTask],
      agentConversations: state.agentConversations.map((conversation) => ({
        ...conversation,
        rounds: conversation.rounds.map((round) =>
          round.id === 'round-a'
            ? {
                ...round,
                outputTaskIds: ['task-deleted', 'task-live'],
                responseOutput: JSON.parse(rawResponsePayload).output,
              }
            : round,
        ),
      })),
    }))

    await removeTask(deletedTask)

    const state = useStore.getState()
    const serializedConversations = JSON.stringify(state.agentConversations)
    const remainingTaskPayload = state.tasks.find((item) => item.id === 'task-live')?.rawResponsePayload ?? ''
    expect(serializedConversations).not.toContain('deleted-base64')
    expect(remainingTaskPayload).not.toContain('deleted-base64')
    expect(serializedConversations).toContain('live-base64')
    expect(remainingTaskPayload).toContain('live-base64')
  })

  it('does not corrupt batch task payloads when deleting one of the batch tasks', async () => {
    const batchDeletedPayload = JSON.stringify(
      {
        output: [{ type: 'image_generation_call', id: 'batch-deleted-call', result: 'batch-deleted-base64' }],
      },
      null,
      2,
    )
    const batchLivePayload = JSON.stringify(
      {
        output: [{ type: 'image_generation_call', id: 'batch-live-call', result: 'batch-live-base64' }],
      },
      null,
      2,
    )
    const batchDeletedTask = task({
      id: 'batch-task-deleted',
      outputImages: ['batch-img-deleted'],
      rawResponsePayload: batchDeletedPayload,
      sourceMode: 'agent',
      agentRoundId: 'round-a',
      agentToolCallId: 'batch-deleted-call',
      agentBatchCallId: 'batch-fc-1',
    })
    const batchLiveTask = task({
      id: 'batch-task-live',
      outputImages: ['batch-img-live'],
      rawResponsePayload: batchLivePayload,
      sourceMode: 'agent',
      agentRoundId: 'round-a',
      agentToolCallId: 'batch-live-call',
      agentBatchCallId: 'batch-fc-1',
    })
    useStore.setState((state) => ({
      tasks: [batchDeletedTask, batchLiveTask],
      agentConversations: state.agentConversations.map((conversation) => ({
        ...conversation,
        rounds: conversation.rounds.map((round) =>
          round.id === 'round-a'
            ? {
                ...round,
                outputTaskIds: ['batch-task-deleted', 'batch-task-live'],
                responseOutput: [
                  { type: 'function_call', name: 'generate_image_batch', call_id: 'batch-fc-1', arguments: '{}' },
                  {
                    type: 'function_call_output',
                    call_id: 'batch-fc-1',
                    output: '{"images":[{"id":"1","status":"done"},{"id":"2","status":"done"}]}',
                  },
                ],
              }
            : round,
        ),
      })),
    }))

    await removeTask(batchDeletedTask)

    const state = useStore.getState()
    const liveTaskPayload = state.tasks.find((item) => item.id === 'batch-task-live')?.rawResponsePayload ?? ''
    expect(liveTaskPayload).toContain('batch-live-base64')
    expect(liveTaskPayload).not.toContain('batch-deleted-base64')
    const serializedConversations = JSON.stringify(state.agentConversations)
    expect(serializedConversations).toContain('function_call_output')
    expect(serializedConversations).not.toContain('batch-deleted-base64')
  })
})

describe('agent batch reference resolution', () => {
  const responsesProfile = createDefaultOpenAIProfile({
    id: 'responses-profile',
    apiKey: 'test-key',
    apiMode: 'responses',
    model: DEFAULT_RESPONSES_MODEL,
  })

  beforeEach(async () => {
    await clearImages()
    await putImage(imageA)
    await putImage(imageB)
    vi.mocked(callAgentResponsesApi).mockClear()
    vi.mocked(callBatchImageSingle).mockClear()
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        apiMode: 'responses',
        model: DEFAULT_RESPONSES_MODEL,
        profiles: [responsesProfile],
        activeProfileId: responsesProfile.id,
      }),
      prompt: '继续生成',
      inputImages: [],
      maskDraft: null,
      params: { ...DEFAULT_PARAMS },
      appMode: 'agent',
      tasks: [
        task({ id: 'task-branch-a', outputImages: [imageA.id], sourceMode: 'agent', agentRoundId: 'round-2-a' }),
        task({ id: 'task-branch-b', outputImages: [imageB.id], sourceMode: 'agent', agentRoundId: 'round-2-b' }),
      ],
      agentConversations: [
        agentConversation({
          id: 'conversation-a',
          activeRoundId: 'round-2-b',
          rounds: [
            {
              id: 'round-1',
              index: 1,
              parentRoundId: null,
              userMessageId: 'user-1',
              assistantMessageId: 'assistant-1',
              prompt: '画基础图',
              inputImageIds: [],
              outputTaskIds: [],
              status: 'done',
              error: null,
              createdAt: 1,
              finishedAt: 2,
            },
            {
              id: 'round-2-a',
              index: 2,
              parentRoundId: 'round-1',
              userMessageId: 'user-2-a',
              assistantMessageId: 'assistant-2-a',
              prompt: '分支 A',
              inputImageIds: [],
              outputTaskIds: ['task-branch-a'],
              status: 'done',
              error: null,
              createdAt: 3,
              finishedAt: 4,
            },
            {
              id: 'round-2-b',
              index: 2,
              parentRoundId: 'round-1',
              userMessageId: 'user-2-b',
              assistantMessageId: 'assistant-2-b',
              prompt: '分支 B',
              inputImageIds: [],
              outputTaskIds: ['task-branch-b'],
              status: 'done',
              error: null,
              createdAt: 5,
              finishedAt: 6,
            },
          ],
          messages: [
            { id: 'user-1', role: 'user', content: '画基础图', roundId: 'round-1', createdAt: 1 },
            { id: 'assistant-1', role: 'assistant', content: '完成', roundId: 'round-1', createdAt: 2 },
            { id: 'user-2-a', role: 'user', content: '分支 A', roundId: 'round-2-a', createdAt: 3 },
            {
              id: 'assistant-2-a',
              role: 'assistant',
              content: '完成',
              roundId: 'round-2-a',
              outputTaskIds: ['task-branch-a'],
              createdAt: 4,
            },
            { id: 'user-2-b', role: 'user', content: '分支 B', roundId: 'round-2-b', createdAt: 5 },
            {
              id: 'assistant-2-b',
              role: 'assistant',
              content: '完成',
              roundId: 'round-2-b',
              outputTaskIds: ['task-branch-b'],
              createdAt: 6,
            },
          ],
        }),
      ],
      activeAgentConversationId: 'conversation-a',
      agentEditingRoundId: null,
      showToast: vi.fn(),
    })
  })

  it('resolves batch references from the active branch path only', async () => {
    vi.mocked(callAgentResponsesApi)
      .mockResolvedValueOnce({
        text: '',
        images: [],
        outputItems: [
          {
            type: 'function_call',
            name: 'generate_image_batch',
            call_id: 'batch-call',
            arguments: JSON.stringify({
              images: [
                {
                  id: 'next-image',
                  prompt: '参考 <ref id="round-2-image-1" /> 生成',
                  reference_ids: ['round-2-image-1'],
                },
              ],
            }),
          },
        ],
        responseId: 'response-1',
      })
      .mockResolvedValueOnce({
        text: '完成',
        images: [],
        outputItems: [{ type: 'message', content: [{ type: 'output_text', text: '完成' }] }],
        responseId: 'response-2',
      })

    await submitAgentMessage()

    for (let i = 0; i < 5 && vi.mocked(callBatchImageSingle).mock.calls.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    expect(callBatchImageSingle).toHaveBeenCalled()
    const batchArgs = vi.mocked(callBatchImageSingle).mock.calls[0][0]
    expect(batchArgs.referenceImageDataUrls).toEqual([imageB.dataUrl])
    expect(batchArgs.referenceImageDataUrls).not.toContain(imageA.dataUrl)
    expect(batchArgs.referenceIds).toEqual(['round-2-image-1'])
  })
})

describe('agent assistant regeneration', () => {
  const responsesProfile = createDefaultOpenAIProfile({
    id: 'openai-responses',
    apiKey: 'openai-key',
    apiMode: 'responses',
  })

  beforeEach(() => {
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [responsesProfile],
        activeProfileId: responsesProfile.id,
        alwaysShowRetryButton: false,
      }),
      params: { ...DEFAULT_PARAMS, n: 4 },
      agentEditingRoundId: 'round-a',
      agentConversations: [
        agentConversation({
          id: 'conversation-a',
          activeRoundId: 'round-a',
          rounds: [
            {
              id: 'round-a',
              index: 1,
              parentRoundId: null,
              userMessageId: 'user-a',
              assistantMessageId: 'assistant-a',
              prompt: '画一只猫',
              inputImageIds: [imageA.id],
              outputTaskIds: [],
              status: 'done',
              error: null,
              createdAt: 1,
              finishedAt: 2,
            },
          ],
          messages: [
            {
              id: 'user-a',
              role: 'user',
              content: '画一只猫',
              roundId: 'round-a',
              inputImageIds: [imageA.id],
              createdAt: 1,
            },
            { id: 'assistant-a', role: 'assistant', content: '已完成。', roundId: 'round-a', createdAt: 2 },
          ],
        }),
      ],
      toast: null,
      showToast: vi.fn(),
      setConfirmDialog: vi.fn(),
    })
  })

  it('creates a sibling round from the assistant message regardless of retry setting', async () => {
    await regenerateAgentAssistantMessage('conversation-a', 'round-a')

    const conversation = useStore.getState().agentConversations[0]
    const newRound = conversation.rounds.find((round) => round.id !== 'round-a')
    expect(newRound).toMatchObject({
      index: 1,
      parentRoundId: null,
      prompt: '画一只猫',
      inputImageIds: [imageA.id],
      status: 'running',
      outputTaskIds: [],
    })
    expect(conversation.activeRoundId).toBe(newRound?.id)
    expect(conversation.messages).toContainEqual(
      expect.objectContaining({
        role: 'user',
        content: '画一只猫',
        roundId: newRound?.id,
        inputImageIds: [imageA.id],
      }),
    )
    expect(useStore.getState().agentEditingRoundId).toBeNull()
  })

  it('overwrites the same round when regenerating an error assistant message', async () => {
    useStore.setState({
      agentConversations: [
        agentConversation({
          id: 'conversation-a',
          activeRoundId: 'round-a',
          rounds: [
            {
              id: 'round-a',
              index: 1,
              parentRoundId: null,
              userMessageId: 'user-a',
              assistantMessageId: 'assistant-a',
              prompt: '画一只猫',
              inputImageIds: [imageA.id],
              outputTaskIds: ['task-a'],
              status: 'error',
              error: '失败',
              createdAt: 1,
              finishedAt: 2,
            },
          ],
          messages: [
            {
              id: 'user-a',
              role: 'user',
              content: '画一只猫',
              roundId: 'round-a',
              inputImageIds: [imageA.id],
              createdAt: 1,
            },
            {
              id: 'assistant-a',
              role: 'assistant',
              content: '请求失败：失败',
              roundId: 'round-a',
              outputTaskIds: ['task-a'],
              createdAt: 2,
            },
          ],
        }),
      ],
    })

    await regenerateAgentAssistantMessage('conversation-a', 'round-a')

    const conversation = useStore.getState().agentConversations[0]
    expect(conversation.rounds).toHaveLength(1)
    expect(conversation.activeRoundId).toBe('round-a')
    expect(conversation.rounds[0]).toMatchObject({
      id: 'round-a',
      status: 'running',
      error: null,
      outputTaskIds: [],
      finishedAt: null,
    })
    expect(conversation.messages.find((message) => message.id === 'assistant-a')).toMatchObject({
      content: '',
      outputTaskIds: [],
    })
  })
})

describe('reused task API profile', () => {
  const openaiProfile = createDefaultOpenAIProfile({ id: 'openai-profile', apiKey: 'openai-key' })
  const falProfile = createDefaultFalProfile({ id: 'fal-profile', name: 'fal 配置', apiKey: 'fal-key' })

  beforeEach(() => {
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [openaiProfile, falProfile],
        activeProfileId: openaiProfile.id,
        reuseTaskApiProfileTemporarily: true,
      }),
      prompt: '',
      inputImages: [],
      maskDraft: null,
      params: { ...DEFAULT_PARAMS },
      tasks: [],
      showSettings: false,
      toast: null,
      reusedTaskApiProfileId: null,
      reusedTaskApiProfileName: null,
      reusedTaskApiProfileMissing: false,
      pendingTaskCategory: null,
      showToast: vi.fn(),
      setConfirmDialog: vi.fn(),
    })
  })

  it('resolves a task API profile by stored profile id', () => {
    const resolved = getTaskApiProfile(
      useStore.getState().settings,
      task({ apiProvider: 'fal', apiProfileId: falProfile.id }),
    )

    expect(resolved?.id).toBe(falProfile.id)
  })

  it('does not resolve a task API profile by stored name or model', () => {
    const resolved = getTaskApiProfile(
      useStore.getState().settings,
      task({
        apiProvider: 'fal',
        apiProfileName: falProfile.name,
        apiModel: falProfile.model,
      }),
    )

    expect(resolved).toBeNull()
  })

  it('reuses the task API profile temporarily without switching the active profile', async () => {
    await reuseConfig(
      task({
        apiProvider: 'fal',
        apiProfileId: falProfile.id,
        params: { ...DEFAULT_PARAMS, n: 8, size: 'auto', quality: 'auto' },
      }),
    )

    const state = useStore.getState()
    expect(state.settings.activeProfileId).toBe(openaiProfile.id)
    expect(state.reusedTaskApiProfileId).toBe(falProfile.id)
    expect(state.params).toMatchObject({ n: 4, size: '1360x1024', quality: 'high' })
    expect(state.showToast).toHaveBeenCalledWith('已临时复用该任务的 API 配置「fal 配置」', 'success')
  })

  it('keeps selected image mentions when reusing a task with different current input images', async () => {
    await clearImages()
    await putImage(imageA)
    await putImage(imageB)
    const taskPrompt = `参考 ${getSelectedImageMentionLabel(1)} 生成`

    useStore.setState({
      prompt: `当前 ${getSelectedImageMentionLabel(1)}`,
      inputImages: [
        { id: 'current-x', dataUrl: 'data:image/png;base64,x' },
        { id: 'current-y', dataUrl: 'data:image/png;base64,y' },
      ],
    })

    await reuseConfig(
      task({
        apiProvider: 'openai',
        apiProfileId: openaiProfile.id,
        prompt: taskPrompt,
        inputImageIds: [imageA.id, imageB.id],
      }),
    )

    const state = useStore.getState()
    expect(state.inputImages.map((img) => img.id)).toEqual([imageA.id, imageB.id])
    expect(state.prompt).toBe(taskPrompt)
  })

  it('clears temporary reuse when switching current settings to the reused API profile', async () => {
    await reuseConfig(task({ apiProvider: 'fal', apiProfileId: falProfile.id }))

    useStore.getState().setSettings({ activeProfileId: falProfile.id })

    const state = useStore.getState()
    expect(state.settings.activeProfileId).toBe(falProfile.id)
    expect(state.reusedTaskApiProfileId).toBeNull()
    expect(state.reusedTaskApiProfileMissing).toBe(false)
  })

  it('normalizes reused params to the current API profile when temporary reuse is disabled', async () => {
    useStore.setState({
      settings: normalizeSettings({
        ...useStore.getState().settings,
        reuseTaskApiProfileTemporarily: false,
      }),
    })

    await reuseConfig(
      task({
        apiProvider: 'fal',
        apiProfileId: falProfile.id,
        params: { ...DEFAULT_PARAMS, n: 8, size: 'auto', quality: 'auto' },
      }),
    )

    const state = useStore.getState()
    expect(state.settings.activeProfileId).toBe(openaiProfile.id)
    expect(state.reusedTaskApiProfileId).toBeNull()
    expect(state.params).toMatchObject({ n: 8, size: 'auto', quality: 'auto' })
  })

  it('asks whether to submit with current API profile when the reused API profile is missing', async () => {
    await reuseConfig(task({ apiProvider: 'fal', apiProfileId: 'missing-profile' }))

    const state = useStore.getState()
    expect(state.tasks).toEqual([])
    expect(state.setConfirmDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        title: '找不到 API 配置',
        message: '找不到复用任务所使用的 API 配置「未知配置」，要使用当前的 API 配置「默认」提交任务吗？',
        confirmText: '使用当前配置提交',
        cancelText: '放弃提交',
      }),
    )
    expect(state.showSettings).toBe(false)
  })
})
