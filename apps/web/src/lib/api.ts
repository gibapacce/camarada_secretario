import type {
  TaskDetailsResult as DbTaskDetails,
  MemberContext,
  Task,
  TaskCounts,
  TaskListResult,
  TaskPhoto,
  TaskResult,
} from '@camarada/db';
import { errorMessage } from '@camarada/persona';

export type {
  MemberContext,
  RecurrenceRule,
  RecurrenceScope,
  Task,
  TaskCounts,
  TaskEvent,
  TaskListResult,
  TaskResult,
} from '@camarada/db';

/** Foto como o Worker devolve: sem o caminho interno, com URL temporária (ou null se indisponível). */
export type Photo = Omit<TaskPhoto, 'storage_path'> & { url?: string | null };
export type TaskDetailsResult = Omit<DbTaskDetails, 'photos'> & { photos?: Photo[] };
export type PhotoResult = {
  ok: true;
  event: string;
  task: Task;
  photo: Photo;
  replayed?: boolean;
};

export type PersonaIntensity = MemberContext['member']['persona_intensity'];
export type GuidanceMode = MemberContext['member']['guidance_mode'];

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

export interface ListParams {
  view: 'open' | 'overdue' | 'due' | 'completed' | 'all';
  assignee?: string;
  shared?: boolean;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
  q?: string;
  room?: string;
  category?: string;
  sort?: 'due' | 'priority' | 'recent';
  /** `personal` lista só os itens privados de quem está logado; sem valor, a casa. */
  module?: Task['module'];
}

export interface RecurrenceInput {
  frequency: 'daily' | 'weekly' | 'monthly';
  interval?: number;
  byWeekday?: number[];
  dayOfMonth?: number;
  localTime: string;
}

export interface UpdateTaskOptions {
  recurrence?: RecurrenceInput;
  recurrenceScope?: 'this' | 'following';
  stopRecurrence?: boolean;
}

export interface CreateTaskInput {
  title: string;
  description?: string;
  assignedToMemberId?: string | null;
  dueAt?: string;
  priority?: Task['priority'];
  effort?: number;
  category?: string;
  room?: string;
  recurrence?: RecurrenceInput;
  remindBeforeMinutes?: number[];
  reminderMode?: Task['reminder_mode'];
  remindAtDue?: boolean;
  module?: Task['module'];
  location?: string;
  preparation?: string;
}

export interface TaskChanges {
  title?: string;
  description?: string | null;
  assignedToMemberId?: string | null;
  dueAt?: string | null;
  priority?: Task['priority'];
  effort?: number | null;
  category?: string | null;
  room?: string | null;
  remindBeforeMinutes?: number[];
  reminderMode?: Task['reminder_mode'];
  remindAtDue?: boolean;
  location?: string | null;
  preparation?: string | null;
}

export type TaskAction = 'complete' | 'reopen' | 'cancel';

export interface PreferencesInput {
  personaIntensity?: PersonaIntensity;
  guidanceMode?: GuidanceMode;
  reminders?: { before24h?: boolean; due?: boolean; overdue?: boolean };
  summaries?: {
    dailyEnabled?: boolean;
    dailyTime?: string;
    weeklyEnabled?: boolean;
    weeklyDay?: number;
    weeklyTime?: string;
    agendaEnabled?: boolean;
    agendaTime?: string;
  };
}

export interface HouseholdSettingsInput {
  quietStart?: string;
  quietEnd?: string;
  overdueReminderTime?: string;
  overdueReminderDays?: number;
}

export type TrainingInput =
  | { action: 'start' | 'pause' | 'resume' | 'finish' }
  | { action: 'step'; step: number }
  | { action: 'tip'; tip: string };

export interface UndoTarget {
  taskId?: string;
  batchId?: string;
  expectedUpdatedAt?: string;
}

export interface Api {
  me(): Promise<MemberContext>;
  updatePreferences(p: PreferencesInput): Promise<unknown>;
  updateTraining(input: TrainingInput): Promise<unknown>;
  updateHouseholdSettings(s: HouseholdSettingsInput): Promise<unknown>;
  listTasks(params: ListParams): Promise<TaskListResult>;
  taskCounts(): Promise<TaskCounts>;
  getTask(id: string): Promise<TaskDetailsResult>;
  createTask(input: CreateTaskInput, key: string): Promise<TaskResult>;
  updateTask(
    id: string,
    changes: TaskChanges,
    key: string,
    options?: UpdateTaskOptions,
  ): Promise<TaskResult>;
  taskAction(
    id: string,
    action: TaskAction,
    key: string,
    stopRecurrence?: boolean,
  ): Promise<TaskResult>;
  undo(key: string, target?: UndoTarget): Promise<TaskResult>;
  uploadPhoto(taskId: string, file: Blob, caption: string, key: string): Promise<PhotoResult>;
  deletePhoto(photoId: string, key: string): Promise<PhotoResult>;
  assistant(
    text: string,
    key: string,
  ): Promise<{ ok: true; reply: string; changed: boolean; actions?: AssistantQuickAction[][] }>;
  createTelegramLink(): Promise<TelegramLink>;
  unlinkTelegram(): Promise<unknown>;
}

export interface AssistantQuickAction {
  label: string;
  text: string;
}

export interface TelegramLink {
  ok: true;
  code: string;
  expires_in_minutes: number;
  /** Presente só quando o nome do bot está configurado no Worker. */
  link?: string;
}

export function createApi(
  getToken: () => Promise<string | null>,
  fetchFn: typeof fetch = fetch,
): Api {
  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    key?: string,
  ): Promise<T> {
    const token = await getToken();
    if (!token) {
      throw new ApiError(401, 'unauthorized');
    }
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    const isForm = body instanceof FormData;
    if (body !== undefined && !isForm) {
      headers['content-type'] = 'application/json';
    }
    if (key) {
      headers['idempotency-key'] = key;
    }
    let res: Response;
    try {
      res = await fetchFn(path, {
        method,
        headers,
        ...(body !== undefined && { body: isForm ? body : JSON.stringify(body) }),
      });
    } catch {
      throw new ApiError(0, 'network_error');
    }
    const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
    if (!res.ok || data?.ok === false) {
      throw new ApiError(res.status, data?.error ?? 'unexpected_error');
    }
    return data as T;
  }

  const enc = encodeURIComponent;

  return {
    me: () => request('GET', '/api/me'),
    updatePreferences: (p) => request('PATCH', '/api/me/preferences', p),
    updateTraining: (input) => request('POST', '/api/me/training', input),
    updateHouseholdSettings: (s) => request('PATCH', '/api/households/settings', s),
    listTasks: (p) => {
      const q = new URLSearchParams({ view: p.view });
      if (p.assignee) q.set('assignee', p.assignee);
      if (p.shared) q.set('shared', 'true');
      if (p.from) q.set('from', p.from);
      if (p.to) q.set('to', p.to);
      if (p.limit) q.set('limit', String(p.limit));
      if (p.offset) q.set('offset', String(p.offset));
      if (p.q?.trim()) q.set('q', p.q.trim());
      if (p.room?.trim()) q.set('room', p.room.trim());
      if (p.category?.trim()) q.set('category', p.category.trim());
      if (p.sort && p.sort !== 'due') q.set('sort', p.sort);
      if (p.module === 'personal') q.set('module', 'personal');
      return request('GET', `/api/tasks?${q.toString()}`);
    },
    taskCounts: () => request('GET', '/api/summary'),
    getTask: (id) => request('GET', `/api/tasks/${enc(id)}`),
    createTask: (input, key) => request('POST', '/api/tasks', input, key),
    updateTask: (id, changes, key, options) =>
      request('PATCH', `/api/tasks/${enc(id)}`, { changes, ...options }, key),
    taskAction: (id, action, key, stopRecurrence) =>
      request(
        'POST',
        `/api/tasks/${enc(id)}/${action}`,
        action === 'cancel' ? { stopRecurrence: stopRecurrence === true } : undefined,
        key,
      ),
    undo: (key, target) => request('POST', '/api/undo', target, key),
    uploadPhoto: (taskId, file, caption, key) => {
      const form = new FormData();
      form.set('file', file, 'foto');
      if (caption.trim()) form.set('caption', caption.trim());
      return request('POST', `/api/tasks/${enc(taskId)}/photos`, form, key);
    },
    deletePhoto: (photoId, key) => request('DELETE', `/api/photos/${enc(photoId)}`, undefined, key),
    assistant: (text, key) => request('POST', '/api/assistant', { text }, key),
    createTelegramLink: () => request('POST', '/api/me/telegram'),
    unlinkTelegram: () => request('DELETE', '/api/me/telegram'),
  };
}

export function errorText(error: unknown): string {
  return errorMessage(error instanceof ApiError ? error.code : 'unexpected_error');
}

// Falhas 5xx que acontecem antes de qualquer gravação.
const FAILED_BEFORE_WRITE = new Set(['auth_unavailable', 'not_configured', 'storage_unavailable']);

/**
 * A requisição pode ter sido gravada mesmo sem resposta válida (conexão caiu, erro no servidor
 * ou corpo ilegível). Recusas 4xx são certas: nada mudou.
 */
export function outcomeUnknown(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  if (error.status === 0) return true;
  if (error.status < 300) return error.code === 'unexpected_error';
  return error.status >= 500 && !FAILED_BEFORE_WRITE.has(error.code);
}
