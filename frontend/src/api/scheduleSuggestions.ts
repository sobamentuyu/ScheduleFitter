import type { ScheduleSuggestion, ScheduleSuggestionEvent } from '@/types/scheduleSuggestion.ts'
import { validEvent, MAX_INPUT } from '@/utils/chatHistory.ts'
import { EventRequestError } from '@/api/events.ts'
import type { CalendarEvent, CreateEventPayload } from '@/types/event.ts'
import type { ExistingEventUpdate } from '@/types/scheduleSuggestion.ts'

function contextPayload(request: string, events: ScheduleSuggestionEvent[], target: string | null) {
  if ([...request].length > MAX_INPUT) throw new Error('入力は4,000文字以内にしてください。')
  const editing_events = events.map(event => ({
    draft_id: event.draft_id, context_notes: event.context_notes, edit_state: 'editing',
    title: event.title, description: event.description, location: event.location, category: event.category,
    start_at: event.start_at, end_at: event.end_at, all_day: event.all_day, missing_fields: event.missing_fields,
  }))
  if (events.length > 10 || new TextEncoder().encode(JSON.stringify(editing_events)).length > 32000) {
    throw new Error('編集中の予定データが大きすぎます。不要な候補を取り消してください。')
  }
  return { request, editing_events, target_draft_id: target }
}

export type ApproveScheduleSuggestionPayload = {
  creates: CreateEventPayload[]
  updates: ExistingEventUpdate[]
  deletes: number[]
}

export type ApproveScheduleSuggestionResult = {
  created: CalendarEvent[]
  updated_count: number
  deleted_count: number
}

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:8080'

export const IMAGE_MAX_BYTES = 8 * 1024 * 1024

export const IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
])

export function validateScheduleImage(file: File): string | null {
  if (file.size > IMAGE_MAX_BYTES) {
    return '画像は8MB以下にしてください'
  }

  if (!isAllowedImageType(file)) {
    return '対応していない画像形式です'
  }

  return null
}

function isAllowedImageType(file: File): boolean {
  if (IMAGE_MIME_TYPES.has(file.type)) {
    return true
  }

  if (file.type === '') {
    return /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name)
  }

  return false
}

async function readSuggestionResponse(res: Response): Promise<ScheduleSuggestion> {
  const body = (await res.json().catch(() => null)) as
    | { suggestion?: ScheduleSuggestion; error?: string }
    | null

  if (!res.ok) {
    if (res.status === 401) {
      throw new EventRequestError('ログインが必要です', false)
    }
    if (res.status === 422) {
      throw new Error(body?.error ?? '入力内容を確認してください')
    }
    throw new Error('予定を読み取れませんでした。もう一度送ってみてください。')
  }

  if (!body?.suggestion) {
    throw new Error('予定を読み取れませんでした。もう一度送ってみてください。')
  }

  if (!Array.isArray(body.suggestion.events) || !body.suggestion.events.every(validEvent)) {
    throw new Error('予定データの形式が正しくありません。もう一度送信してください。')
  }

  return body.suggestion
}

export async function createScheduleSuggestion(
  request: string,
  events: ScheduleSuggestionEvent[] = [],
  target: string | null = null,
): Promise<ScheduleSuggestion> {
  const res = await fetch(`${API_BASE}/api/schedule-suggestions`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(contextPayload(request, events, target)),
  })

  return readSuggestionResponse(res)
}

export async function createScheduleSuggestionFromImage(
  file: File,
  request = '',
  events: ScheduleSuggestionEvent[] = [],
  target: string | null = null,
): Promise<ScheduleSuggestion> {
  const body = new FormData()
  body.append('image', file)
  const context = contextPayload(request, events, target)
  body.append('editing_events', JSON.stringify(context.editing_events))
  if (target) body.append('target_draft_id', target)
  if (request !== '') {
    body.append('request', request)
  }

  const res = await fetch(`${API_BASE}/api/schedule-suggestions`, {
    method: 'POST',
    credentials: 'include',
    body,
  })

  return readSuggestionResponse(res)
}

export async function approveScheduleSuggestion(
  payload: ApproveScheduleSuggestionPayload,
): Promise<ApproveScheduleSuggestionResult> {
  const res = await fetch(`${API_BASE}/api/schedule-suggestions/approve`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  })

  const body = (await res.json().catch(() => null)) as
    | (ApproveScheduleSuggestionResult & { error?: string })
    | null

  if (!res.ok) {
    if (res.status === 401) {
      throw new EventRequestError('ログインが必要です', false)
    }
    if (res.status === 422) {
      throw new EventRequestError(body?.error ?? '予定を保存できませんでした', false)
    }
    throw new EventRequestError(body?.error ?? '予定を保存できませんでした', res.status >= 500)
  }

  if (!body || !Array.isArray(body.created)) {
    throw new Error('予定を保存できませんでした')
  }

  return {
    created: body.created,
    updated_count: body.updated_count ?? 0,
    deleted_count: body.deleted_count ?? 0,
  }
}
