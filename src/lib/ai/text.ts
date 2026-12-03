import { GoogleGenAI } from '@google/genai'

const MODEL = process.env.GEMINI_TEXT_MODEL || 'gemini-3.7-flash'

export class MissingKeyError extends Error {}

export interface GenerateTextParams {
  prompt: string
  system?: string
  /** Ask the model to return JSON (used for structured brainstorm ideas). */
  json?: boolean
  /** Images the model should look at along with the prompt (base64, no prefix). */
  images?: { b64: string; mime?: string }[]
  /** Sampling temperature; defaults to 0.9 (creative writing). */
  temperature?: number
}

/** Server-only text generation via Gemini. Reuses GEMINI_API_KEY. */
export async function generateText({
  prompt,
  system,
  json,
  images,
  temperature = 0.9,
}: GenerateTextParams): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) throw new MissingKeyError('GEMINI_API_KEY is not set')

  const ai = new GoogleGenAI({ apiKey })
  const contents = images?.length
    ? [
        {
          role: 'user',
          parts: [
            { text: prompt },
            ...images.map((im) => ({
              inlineData: { mimeType: im.mime ?? 'image/png', data: im.b64 },
            })),
          ],
        },
      ]
    : prompt
  const res = await ai.models.generateContent({
    model: MODEL,
    contents,
    config: {
      ...(system ? { systemInstruction: system } : {}),
      ...(json ? { responseMimeType: 'application/json' } : {}),
      temperature,
    },
  })
  return res.text ?? ''
}

export function writingAvailable(): { available: boolean } {
  return { available: Boolean(process.env.GEMINI_API_KEY) }
}
