import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDefaultOpenAIProfile } from './apiProfiles'
import { DEFAULT_AMAZON_PROMPT_DRAFT } from './amazonPrompt'
import { callAmazonPlannerApi } from './listingPlannerApi'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function createPlannerPayload() {
  return {
    product: {
      title: 'Travel mug',
      category: 'Kitchen',
      brand: '',
      color: 'black',
      material: 'steel',
      audience: 'commuters',
      packageIncludes: 'mug and lid',
    },
    sellingPoints: ['leak resistant'],
    seriesStyleGuide: 'Clean commercial product photography.',
    styleCandidates: Array.from({ length: 3 }, (_, index) => ({
      label: `风格 ${index + 1}`,
      description: '简洁商业风格',
      prompt: 'Clean commercial style board.',
      negativePrompt: 'blur',
    })),
    imagePlans: ['MAIN', 'PT01', 'PT02', 'PT03', 'PT04', 'PT05', 'PT06'].map((slot) => ({
      slot,
      label: slot,
      planMarkdown: `${slot} plan`,
      prompt: `${slot} product image`,
      negativePrompt: 'blur',
    })),
  }
}

describe('Amazon planner API lifecycle', () => {
  it('reports request and parsing stages', async () => {
    const onStage = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ choices: [{ message: { content: JSON.stringify(createPlannerPayload()) } }] }),
            {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            },
          ),
      ),
    )
    const profile = createDefaultOpenAIProfile({ apiMode: 'chat', apiKey: 'test', timeout: 5 })

    const result = await callAmazonPlannerApi({
      listingText: 'Travel mug listing',
      baseDraft: DEFAULT_AMAZON_PROMPT_DRAFT,
      profile,
      onStage,
    })

    expect(result.plans).toHaveLength(7)
    expect(onStage.mock.calls).toEqual([['requesting'], ['parsing']])
  })

  it('normalizes a package contents array returned by a non-strict chat API', async () => {
    const payload = createPlannerPayload()
    const responsePayload = {
      ...payload,
      product: {
        ...payload.product,
        packageIncludes: ['mug', ' lid ', '', 2],
      },
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(responsePayload) } }] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    )
    const profile = createDefaultOpenAIProfile({ apiMode: 'chat', apiKey: 'test', timeout: 5 })

    const result = await callAmazonPlannerApi({
      listingText: 'Travel mug listing',
      baseDraft: DEFAULT_AMAZON_PROMPT_DRAFT,
      profile,
    })

    expect(result.parsed.inferred.packageIncludes).toBe('mug\nlid')
    expect(result.plans).toHaveLength(7)
  })

  it('stops a stalled request at the configured timeout', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), {
              once: true,
            })
          }),
      ),
    )
    const profile = createDefaultOpenAIProfile({ apiMode: 'chat', apiKey: 'test', timeout: 2 })
    const request = callAmazonPlannerApi({
      listingText: 'Travel mug listing',
      baseDraft: DEFAULT_AMAZON_PROMPT_DRAFT,
      profile,
    })

    const rejection = expect(request).rejects.toThrow('AI 策划请求超过 2 秒，已自动停止')
    await vi.advanceTimersByTimeAsync(2_000)
    await rejection
  })

  it('extracts JSON wrapped with prose preamble/suffix or code fences', async () => {
    const wrapped = `好的，下面为您生成完整策划 JSON：\n\`\`\`json\n${JSON.stringify(createPlannerPayload())}\n\`\`\`\n如有需要请调整。`
    const balancedOnly = `Result payload:\n${JSON.stringify(createPlannerPayload())}\nThank you!`

    for (const content of [wrapped, balancedOnly]) {
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
        ),
      )
      const profile = createDefaultOpenAIProfile({ apiMode: 'chat', apiKey: 'test', timeout: 5 })
      const result = await callAmazonPlannerApi({
        listingText: 'Travel mug listing',
        baseDraft: DEFAULT_AMAZON_PROMPT_DRAFT,
        profile,
      })
      expect(result.plans).toHaveLength(7)
    }
  })

  it('deduplicates and aligns imagePlans slots against expected listing slots', async () => {
    const payload = createPlannerPayload()
    payload.imagePlans[6] = { ...payload.imagePlans[6]!, slot: 'PT02' } // duplicate PT02 missing PT06
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    )
    const profile = createDefaultOpenAIProfile({ apiMode: 'chat', apiKey: 'test', timeout: 5 })
    const result = await callAmazonPlannerApi({
      listingText: 'Travel mug listing',
      baseDraft: DEFAULT_AMAZON_PROMPT_DRAFT,
      profile,
    })
    expect(result.plans.map((p) => p.slot)).toEqual(['MAIN', 'PT01', 'PT02', 'PT03', 'PT04', 'PT05', 'PT06'])
  })

  it('rejects planner responses with no usable styleCandidates', async () => {
    const payload = { ...createPlannerPayload(), styleCandidates: [] }
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    )
    const profile = createDefaultOpenAIProfile({ apiMode: 'chat', apiKey: 'test', timeout: 5 })
    await expect(
      callAmazonPlannerApi({
        listingText: 'Travel mug listing',
        baseDraft: DEFAULT_AMAZON_PROMPT_DRAFT,
        profile,
      }),
    ).rejects.toThrow('AI 策划结果缺少风格候选方案')
  })

  it('forwards uploaded referenceImageLabels into planner input text', async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(createPlannerPayload()) } }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const profile = createDefaultOpenAIProfile({ apiMode: 'chat', apiKey: 'test', timeout: 5 })

    await callAmazonPlannerApi({
      listingText: 'Travel mug listing',
      baseDraft: DEFAULT_AMAZON_PROMPT_DRAFT,
      profile,
      referenceImageDataUrls: ['data:image/png;base64,AA==', 'data:image/png;base64,BB=='],
      referenceImageLabels: ['主杯体', '吸管配件'],
    })

    const sentBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))
    const userText = sentBody.messages[1].content[0].text as string
    expect(userText).toContain('Uploaded reference image labels: Image 1 = 主杯体; Image 2 = 吸管配件.')
  })
})
