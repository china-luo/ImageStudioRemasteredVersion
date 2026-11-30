import { afterEach, describe, expect, it, vi } from 'vitest'

const dbMocks = vi.hoisted(() => ({
  getImage: vi.fn(),
  getImageThumbnail: vi.fn(),
  getStoredFreshImageThumbnail: vi.fn(),
  getStoredImageThumbnail: vi.fn(),
}))

vi.mock('./db', () => ({
  CURRENT_THUMBNAIL_VERSION: 2,
  getImage: dbMocks.getImage,
  getImageThumbnail: dbMocks.getImageThumbnail,
  getStoredFreshImageThumbnail: dbMocks.getStoredFreshImageThumbnail,
  getStoredImageThumbnail: dbMocks.getStoredImageThumbnail,
}))

import {
  cacheImage,
  clearImageCaches,
  forgetCachedImage,
  getCachedImage,
  scheduleThumbnailBackfill,
} from './imageCache'

describe('imageCache', () => {
  afterEach(() => {
    clearImageCaches()
    vi.clearAllMocks()
    vi.useRealTimers()
  })

  it('stores and evicts cached images independently of the Zustand store', () => {
    clearImageCaches()
    cacheImage('a', 'data:image/png;base64,a')
    expect(getCachedImage('a')).toBe('data:image/png;base64,a')
    forgetCachedImage('a')
    expect(getCachedImage('a')).toBeUndefined()
  })

  it('does not load full images or start duplicate backfill batches while selection is awaiting', async () => {
    vi.useFakeTimers()
    let resolveThumbLookup!: (value: { width?: number; height?: number } | undefined) => void
    dbMocks.getStoredImageThumbnail.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveThumbLookup = resolve
        }),
    )
    dbMocks.getImageThumbnail.mockResolvedValue({
      id: 'img-1',
      thumbnailDataUrl: 'data:image/webp;base64,thumb',
      width: 100,
      height: 100,
      thumbnailVersion: 2,
    })

    scheduleThumbnailBackfill(['img-1'], 'visible')
    await vi.advanceTimersByTimeAsync(250)
    expect(dbMocks.getStoredImageThumbnail).toHaveBeenCalledTimes(1)
    expect(dbMocks.getImage).not.toHaveBeenCalled()

    // A second schedule call while the batch lookup is still awaiting must not launch a duplicate batch.
    scheduleThumbnailBackfill(['img-1'], 'visible')
    await vi.advanceTimersByTimeAsync(250)
    expect(dbMocks.getStoredImageThumbnail).toHaveBeenCalledTimes(1)

    resolveThumbLookup({ width: 100, height: 100 })
    await vi.waitFor(() => expect(dbMocks.getImageThumbnail).toHaveBeenCalledTimes(1))
    expect(dbMocks.getImage).not.toHaveBeenCalled()
  })
})
