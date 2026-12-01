import { describe, expect, it } from 'vitest'
import {
  analyzeBorderWhiteness,
  evaluateProductImageCompliance,
  purifyWhiteBackgroundPixels,
} from './productImageCheck'

function createRgbaImage(width: number, height: number, fill: [number, number, number, number]) {
  const rgba = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = fill[0]
    rgba[i * 4 + 1] = fill[1]
    rgba[i * 4 + 2] = fill[2]
    rgba[i * 4 + 3] = fill[3]
  }
  return rgba
}

function setPixel(
  rgba: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
  color: [number, number, number, number],
) {
  const idx = (y * width + x) * 4
  rgba[idx] = color[0]
  rgba[idx + 1] = color[1]
  rgba[idx + 2] = color[2]
  rgba[idx + 3] = color[3]
}

function getPixel(rgba: Uint8ClampedArray, width: number, x: number, y: number): [number, number, number, number] {
  const idx = (y * width + x) * 4
  return [rgba[idx]!, rgba[idx + 1]!, rgba[idx + 2]!, rgba[idx + 3]!]
}

describe('productImageCheck', () => {
  it('classifies pure-white, near-white gray, and non-white image borders', () => {
    const pureWhite = createRgbaImage(40, 40, [255, 255, 255, 255])
    expect(analyzeBorderWhiteness(pureWhite, 40, 40)).toMatchObject({
      isPureWhite: true,
      status: 'pass',
    })

    const nearWhite = createRgbaImage(40, 40, [242, 242, 244, 255])
    expect(analyzeBorderWhiteness(nearWhite, 40, 40)).toMatchObject({
      isPureWhite: false,
      status: 'near-white',
    })

    const blueBg = createRgbaImage(40, 40, [30, 120, 200, 255])
    expect(analyzeBorderWhiteness(blueBg, 40, 40)).toMatchObject({
      isPureWhite: false,
      status: 'non-white',
    })
  })

  it('purifies edge-connected gray background to RGB(255,255,255) without altering enclosed interior white parts', () => {
    const width = 12
    const height = 12
    const rgba = createRgbaImage(width, height, [238, 238, 240, 255])

    // Draw a closed dark outline box from (3,3) to (8,8) enclosing light-gray interior pixels [238,238,240]
    for (let y = 3; y <= 8; y++) {
      for (let x = 3; x <= 8; x++) {
        const isBorder = x === 3 || x === 8 || y === 3 || y === 8
        if (isBorder) setPixel(rgba, width, x, y, [30, 30, 30, 255])
        else setPixel(rgba, width, x, y, [240, 240, 242, 255])
      }
    }

    const result = purifyWhiteBackgroundPixels(rgba, width, height)
    expect(result.modifiedPixels).toBeGreaterThan(0)
    // Perimeter background turns pure white
    expect(getPixel(result.rgba, width, 0, 0)).toEqual([255, 255, 255, 255])
    expect(getPixel(result.rgba, width, 2, 2)).toEqual([255, 255, 255, 255])
    // Dark outline remains intact
    expect(getPixel(result.rgba, width, 3, 3)).toEqual([30, 30, 30, 255])
    // Enclosed light-gray product body inside the outline MUST stay untouched
    expect(getPixel(result.rgba, width, 5, 5)).toEqual([240, 240, 242, 255])
  })

  it('evaluates resolution and main-image pure-white compliance per workflow', () => {
    const mainWarning = evaluateProductImageCompliance({
      width: 1024,
      height: 1024,
      workflow: 'amazon-listing',
      slot: 'MAIN',
      borderAnalysis: { whiteRatio: 0, avgLuminance: 242, isPureWhite: false, status: 'near-white' },
    })
    expect(mainWarning).toMatchObject({
      resolutionStatus: 'warning',
      whiteBackgroundStatus: 'warning',
      canPurifyWhite: true,
    })

    const secondaryPass = evaluateProductImageCompliance({
      width: 2048,
      height: 2048,
      workflow: 'amazon-listing',
      slot: 'PT01',
      borderAnalysis: { whiteRatio: 0, avgLuminance: 50, isPureWhite: false, status: 'non-white' },
    })
    expect(secondaryPass.resolutionStatus).toBe('pass')
    expect(secondaryPass.whiteBackgroundStatus).toBeUndefined()
    expect(secondaryPass.canPurifyWhite).toBe(false)

    const aplusPass = evaluateProductImageCompliance({
      width: 1464,
      height: 600,
      workflow: 'amazon-aplus',
      slot: 'A+P01',
    })
    expect(aplusPass.resolutionStatus).toBe('pass')
    expect(aplusPass.resolutionLabel).toContain('A+达标')
  })
})
