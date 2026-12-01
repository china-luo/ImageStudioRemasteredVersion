import { describe, expect, it } from 'vitest'
import {
  buildPlannerImageRequest,
  formatProductReferenceLabelsGuide,
  getPlannerSourceIssue,
  resolveSlotInputImages,
  type PlannerSource,
} from './plannerImageRequest'
import { buildAmazonStyleCandidatePrompt } from './listingPlanner'
import type { AmazonMarketplaceId } from './amazonMarketplaces'

const base: Parameters<typeof buildPlannerImageRequest>[0] = {
  platform: 'amazon',
  mode: 'listing',
  plan: { slot: 'PT01', prompt: 'Show the approved product.', negativePrompt: 'No watermarks.' },
  marketplaceId: 'de',
  styleDensityMode: 'rich',
  seriesStyleGuide: 'Preserve product proportions.',
  styleImageId: 'style',
  inputImages: [{ id: 'product' }],
}

const languages: Array<[AmazonMarketplaceId, string]> = [
  ['de', 'German'],
  ['jp', 'Japanese'],
  ['fr', 'French'],
  ['it', 'Italian'],
  ['es', 'Spanish'],
]

describe('final planner requests', () => {
  it.each(languages)('uses only the chosen visible-copy language for %s', (marketplaceId, language) => {
    for (const mode of ['listing', 'aplus'] as const) {
      for (const styleDensityMode of ['rich', 'minimal'] as const) {
        const request = buildPlannerImageRequest({ ...base, marketplaceId, mode, styleDensityMode })
        expect(request.prompt).toContain(`natural ${language}`)
        expect(request.prompt).toContain('copy in the target marketplace language')
        expect(request.prompt).not.toContain('US-English')
      }
    }
  })

  it('builds MAIN with authoritative white and no-added-text rules even with an override', () => {
    const request = buildPlannerImageRequest({
      ...base,
      plan: { ...base.plan, slot: 'MAIN' },
      override: 'Add a headline.',
    })
    expect(request.prompt).toMatch(/^Mandatory Amazon MAIN image rules \(override conflicting/)
    expect(request.prompt).toContain('RGB 255,255,255')
    expect(request.prompt).toContain('85%')
    expect(request.prompt).toContain('Do not add any overlay text')
    expect(request.prompt).not.toContain('Layout density:')
    expect(request.ids).toEqual(['product'])
  })

  it('updates layout and style wording for manually edited legacy text and keeps reference indices', () => {
    const legacy = [
      'Show the lid closed.',
      'Layout density:\n- Use information-rich US-English copy.',
      'Negative prompt:\nNo extra lids.',
      'Style reference rule:\n- The last input image is a hidden style reference.',
    ].join('\n\n')
    const request = buildPlannerImageRequest({
      ...base,
      styleDensityMode: 'minimal',
      inputImages: [{ id: 'style' }, { id: 'product' }],
      override: legacy,
    })
    expect(request.ids).toEqual(['style', 'product'])
    expect(request.styleIndex).toBe(0)
    expect(request.prompt).toContain('Input image 1 is a hidden style reference')
    expect(request.prompt).toContain('Show the lid closed.')
    expect(request.prompt).toContain('refined minimal Amazon layout')
    expect(request.prompt).toContain('Negative prompt:\nNo extra lids.')
    expect(request.prompt).not.toContain('US-English')
    expect(request.prompt).not.toContain('The last input image')
  })

  it('preserves TikTok first-image rules without attaching the selected style board, while TTM02 attaches it', () => {
    const first = buildPlannerImageRequest({
      ...base,
      platform: 'tiktok',
      plan: { ...base.plan, slot: 'TTM01' },
      override: 'Show the front.\n\nNegative prompt:\nNo logos.',
    })
    expect(first.prompt).toMatch(/^Mandatory TikTok Shop US main image generation rules \(override conflicting/)
    expect(first.prompt).toContain('one small real brand-name mark or real brand logo')
    expect(first.prompt).not.toContain('Series style guide:')
    expect(first.prompt).not.toContain('Style reference rule:')
    expect(first.needsStyle).toBe(false)
    expect(first.styleImageId).toBeNull()
    expect(first.ids).toEqual(['product'])
    expect(first.styleIndex).toBe(-1)

    const second = buildPlannerImageRequest({
      ...base,
      platform: 'tiktok',
      plan: { ...base.plan, slot: 'TTM02' },
    })
    expect(second.needsStyle).toBe(true)
    expect(second.styleImageId).toBe('style')
    expect(second.ids).toEqual(['product', 'style'])
    expect(second.styleIndex).toBe(1)
  })

  it('blocks changed facts, missing references, additions and changes to image order', () => {
    const source: PlannerSource = { listingText: 'The real product', referenceImageIds: ['front', 'back'] }
    expect(getPlannerSourceIssue(source, 'The real product', ['front', 'back'])).toBe('')
    expect(getPlannerSourceIssue(source, 'Other product', ['front', 'back'])).toContain('已变化')
    expect(getPlannerSourceIssue(source, 'The real product', ['back'])).toContain('1 张参考图')
    expect(getPlannerSourceIssue(source, 'The real product', ['back', 'front'])).toContain('顺序')
    expect(getPlannerSourceIssue(source, 'The real product', ['front', 'back', 'extra'])).toContain('已变化')
  })

  it('does not claim it has product references when the style board has none', () => {
    const candidate = {
      label: 'Test',
      description: 'Test',
      prompt: 'Make a style board.',
      negativePrompt: 'No words, numbers, or icons.',
    }
    const withoutReferences = buildAmazonStyleCandidatePrompt(candidate)
    expect(withoutReferences).toMatch(/^Mandatory style reference board requirements \(override conflicting/)
    expect(withoutReferences).toContain('No product image is attached')
    expect(withoutReferences).not.toContain('from the uploaded product references')
    expect(buildAmazonStyleCandidatePrompt(candidate, '', true)).toContain('from the uploaded product references')
  })

  it('injects labeled reference guide and filters per-slot input images cleanly', () => {
    const images = [{ id: 'host' }, { id: 'cable' }, { id: 'bag' }]
    const labels = { host: '主电源主机', cable: '红黑电瓶夹' }
    expect(formatProductReferenceLabelsGuide(images, labels)).toContain('- Input image 1: 主电源主机')
    expect(formatProductReferenceLabelsGuide(images, labels)).toContain('- Input image 2: 红黑电瓶夹')

    const filtered = resolveSlotInputImages(images, ['bag', 'host'])
    expect(filtered.map((item) => item.id)).toEqual(['host', 'bag'])
    expect(resolveSlotInputImages(images, ['deleted-id']).map((item) => item.id)).toEqual(['host', 'cable', 'bag'])

    const request = buildPlannerImageRequest({
      ...base,
      inputImages: filtered,
      referenceLabels: { ...labels, bag: '黑色收纳包' },
    })
    expect(request.prompt).toContain('Product reference labels (match each uploaded reference accurately):')
    expect(request.prompt).toContain('- Input image 1: 主电源主机')
    expect(request.prompt).toContain('- Input image 2: 黑色收纳包')
  })
})
