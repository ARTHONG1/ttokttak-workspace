export type DraftKey = {
  kind: 'behavior' | 'subject' | 'elementary' | 'activity'
  area?: string
  length: 'very-short' | 'short' | 'medium' | 'long' | 'very-long'
}
export function target(key: DraftKey): { min: number; max: number; from: number; to: number }
export function neisBytes(text: string): number
export function sentences(text: string): string[]
export function cleanDraft(text: string): string
export function fits(key: DraftKey, text: string): boolean
