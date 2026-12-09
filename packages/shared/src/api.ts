import type {
  GuidanceMode,
  MemberContext,
  PersonaIntensity,
  RecurrenceFrequency,
  RecurrenceRule,
  RecurrenceScope,
  SystemHealth,
  Task,
  TaskCounts,
  TaskDetailsResult as DbTaskDetailsResult,
  TaskEvent,
  TaskListResult,
  TaskModule,
  TaskPhoto,
  TaskPriority,
  TaskResult,
  TaskSort,
  TaskStatus,
  TaskView,
} from '@camarada/db';

export type {
  GuidanceMode,
  MemberContext,
  PersonaIntensity,
  RecurrenceFrequency,
  RecurrenceRule,
  RecurrenceScope,
  SystemHealth,
  Task,
  TaskCounts,
  TaskEvent,
  TaskListResult,
  TaskModule,
  TaskPriority,
  TaskResult,
  TaskSort,
  TaskStatus,
  TaskView,
};

export interface ApiErrorResponse {
  ok: false;
  error: string;
}

/** Foto como o Worker devolve: sem o caminho interno, com URL temporária (ou null se indisponível). */
export type PublicPhoto = Omit<TaskPhoto, 'storage_path'> & { url?: string | null };

export type ApiTaskDetailsResult = Omit<DbTaskDetailsResult, 'photos'> & {
  photos?: PublicPhoto[];
};

export type ApiPhotoResult = {
  ok: true;
  event: string;
  task: Task;
  photo: PublicPhoto;
  replayed?: boolean;
};

export type ApiPhotoOutcome =
  ApiPhotoResult | { ok: false; error: string; task?: Task; replayed?: boolean };

export type HealthResponse =
  | {
      ok: true;
      service: 'camarada-ho-chi-miau';
      configured: false;
    }
  | {
      ok: true;
      service: 'camarada-ho-chi-miau';
      configured: true;
      db: 'ok';
      status: SystemHealth['status'];
      reminders: SystemHealth['reminders'];
    }
  | {
      ok: false;
      service: 'camarada-ho-chi-miau';
      configured: true;
      db: 'error';
      status: 'error';
    };

export interface ListTasksParams {
  view: TaskView;
  assignee?: string;
  shared?: boolean;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
  q?: string;
  room?: string;
  category?: string;
  sort?: TaskSort;
  /** `personal` lista só os itens privados de quem está logado; sem valor, a casa. */
  module?: TaskModule;
}

export interface RecurrenceInput {
  frequency: RecurrenceFrequency;
  interval?: number;
  byWeekday?: number[];
  dayOfMonth?: number;
  localTime: string;
}

export interface UpdateTaskOptions {
  recurrence?: RecurrenceInput;
  recurrenceScope?: RecurrenceScope;
  stopRecurrence?: boolean;
}

export interface CreateTaskRequest {
  title: string;
  description?: string;
  assignedToMemberId?: string | null;
  dueAt?: string;
  priority?: TaskPriority;
  effort?: number;
  category?: string;
  room?: string;
  recurrence?: RecurrenceInput;
  remindBeforeMinutes?: number[];
  reminderMode?: Task['reminder_mode'];
  remindAtDue?: boolean;
  module?: TaskModule;
  location?: string;
  preparation?: string;
}

export interface TaskChanges {
  title?: string;
  description?: string | null;
  assignedToMemberId?: string | null;
  dueAt?: string | null;
  priority?: TaskPriority;
  effort?: number | null;
  category?: string | null;
  room?: string | null;
  remindBeforeMinutes?: number[];
  reminderMode?: Task['reminder_mode'];
  remindAtDue?: boolean;
  location?: string | null;
  preparation?: string | null;
}

export interface UpdateTaskRequest extends UpdateTaskOptions {
  changes: TaskChanges;
}

export type TaskAction = 'complete' | 'reopen' | 'cancel';

export interface CancelTaskRequest {
  stopRecurrence?: boolean;
}

export interface PreferencesRequest {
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

export interface HouseholdSettingsRequest {
  quietStart?: string;
  quietEnd?: string;
  overdueReminderTime?: string;
  overdueReminderDays?: number;
}

export type TrainingRequest =
  | { action: 'start' | 'pause' | 'resume' | 'finish' }
  | { action: 'step'; step: number }
  | { action: 'tip'; tip: string };

export interface UndoRequest {
  taskId?: string;
  batchId?: string;
  expectedUpdatedAt?: string;
}

export interface AssistantRequest {
  text: string;
}

export interface AssistantQuickAction {
  label: string;
  text: string;
}

export interface AssistantResponse {
  ok: true;
  reply: string;
  changed: boolean;
  actions?: AssistantQuickAction[][];
}

export interface TelegramLinkResponse {
  ok: true;
  code: string;
  expires_in_minutes: number;
  /** Presente só quando o nome do bot está configurado no Worker. */
  link?: string;
  bot?: string;
}
