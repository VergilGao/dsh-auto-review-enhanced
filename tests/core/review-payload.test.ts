import { describe, expect, it } from 'vitest'
import {
  analyzeTextPayload,
  fingerprintPayload,
  normalizeVerdictPayload,
} from '../../src/core/review/payload'

const VERDICT = '{"decision":"allow","reason":"authorized"}'

describe('review payload normalization', () => {
  it('strips a BOM, surrounding whitespace, one complete JSON fence and one JSON-string wrapper', () => {
    const raw = `\uFEFF\r\n  \`\`\`json\r\n${JSON.stringify(VERDICT)}\r\n\`\`\`  \r\n`
    const normalized = normalizeVerdictPayload(raw)

    expect(normalized.text).toBe(VERDICT)
    expect(normalized.normalizations).toEqual([
      'strip-bom',
      'trim',
      'strip-json-fence',
      'decode-json-string',
    ])
    expect(JSON.parse(normalized.text)).toEqual({
      decision: 'allow',
      reason: 'authorized',
    })
  })

  it('accepts plain JSON and a bare JSON fence without inventing normalizations', () => {
    expect(normalizeVerdictPayload(VERDICT)).toEqual({
      text: VERDICT,
      normalizations: [],
    })
    expect(normalizeVerdictPayload(`\`\`\`\n${VERDICT}\n\`\`\``)).toEqual({
      text: VERDICT,
      normalizations: ['strip-json-fence'],
    })
  })

  it('does not extract JSON from prose, multiple fences, or partial markdown', () => {
    for (const raw of [
      `Result: ${VERDICT}`,
      `${VERDICT} Thanks`,
      `\`\`\`json\n${VERDICT}\n\`\`\`\nNote: done`,
      `\`\`\`json\n${VERDICT}\n\`\`\`\n\`\`\`json\n${VERDICT}\n\`\`\``,
      `Here is the verdict:\n\`\`\`json\n${VERDICT}\n\`\`\``,
    ]) {
      expect(normalizeVerdictPayload(raw), raw).toEqual({
        text: raw,
        normalizations: [],
      })
    }
  })

  it('decodes at most one JSON-string wrapper and does not guess repairable JSON', () => {
    const twice = JSON.stringify(JSON.stringify(VERDICT))
    const once = normalizeVerdictPayload(twice)
    expect(once.text).toBe(JSON.stringify(VERDICT))
    expect(once.normalizations).toEqual(['decode-json-string'])
    expect(() => JSON.parse(once.text)).not.toThrow()

    for (const raw of [
      "{'decision':'allow','reason':'x'}",
      '{"decision":"allow","reason":"x",}',
      '{decision:"allow",reason:"x"}',
      '{not-json',
    ]) {
      expect(normalizeVerdictPayload(raw), raw).toEqual({ text: raw, normalizations: [] })
    }
  })

  it('classifies response payload shapes without retaining their text', () => {
    expect(analyzeTextPayload('  \n')).toMatchObject({ shape: 'empty' })
    expect(analyzeTextPayload(VERDICT)).toMatchObject({
      shape: 'json-object',
      normalizations: [],
    })
    expect(analyzeTextPayload(`\`\`\`json\n${VERDICT}\n\`\`\``)).toMatchObject({
      shape: 'json-fenced',
      normalizations: ['strip-json-fence'],
    })
    expect(analyzeTextPayload(JSON.stringify(VERDICT))).toMatchObject({
      shape: 'json-double-encoded',
      normalizations: ['decode-json-string'],
    })
    expect(analyzeTextPayload('[1,2]')).toMatchObject({ shape: 'json-other' })
    expect(analyzeTextPayload('{not-json')).toMatchObject({ shape: 'json-malformed' })
    expect(analyzeTextPayload('Looks safe to me.')).toMatchObject({
      shape: 'prose',
      normalizations: [],
    })
    expect(analyzeTextPayload(`\`\`\`json\n{not-json\n\`\`\``)).toMatchObject({
      shape: 'json-fenced',
    })
  })

  it('produces a stable non-cryptographic fingerprint for exact payload comparison', () => {
    expect(fingerprintPayload('')).toBe('cbf29ce484222325')
    expect(fingerprintPayload(VERDICT)).toMatch(/^[0-9a-f]{16}$/)
    expect(fingerprintPayload(VERDICT)).toBe(fingerprintPayload(VERDICT))
    expect(fingerprintPayload(VERDICT)).not.toBe(fingerprintPayload(`${VERDICT} `))
    expect(fingerprintPayload('sensitive text')).not.toContain('sensitive')
  })
})
