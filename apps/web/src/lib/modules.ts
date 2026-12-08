import type { Task } from './api.ts';

/** Casa e Agenda (itens pessoais) têm áreas e URLs separadas, com os mesmos detalhes. */
export function basePath(module: Task['module']): '/tarefas' | '/agenda' {
  return module === 'personal' ? '/agenda' : '/tarefas';
}

/** Antecedências oferecidas para tarefas da casa, em minutos (o banco aceita de 5 a 10080). */
export const REMIND_PRESETS = [15, 60, 180, 1440, 2880];
/** Antecedências oferecidas para compromissos/lembretes da Agenda (padrão: 1 h antes + na hora). */
export const PERSONAL_REMIND_PRESETS = [15, 30, 45, 60];
export const DEFAULT_PERSONAL_REMIND = [60];
/** Evento "no dia" (dia todo, prazo 23:59): lembrete à meia-noite (1439 min) e às 8h (959 min). */
export const ALL_DAY_OFFSETS = [959, 1439];
export const MAX_REMINDERS = 3;
export const MIN_REMINDER_MINUTES = 5;
export const MAX_REMINDER_MINUTES = 10080;

export const OFFSET_UNITS = [
  { value: 1, label: 'minutos' },
  { value: 60, label: 'horas' },
  { value: 1440, label: 'dias' },
] as const;

/** Converte "quantidade + unidade" em minutos; `null` se estiver fora do que o banco aceita. */
export function offsetMinutes(amount: string, unit: number): number | null {
  const n = Number(amount);
  const minutes = n * unit;
  if (!amount.trim() || !Number.isInteger(minutes)) return null;
  return minutes >= MIN_REMINDER_MINUTES && minutes <= MAX_REMINDER_MINUTES ? minutes : null;
}

export function formatOffset(minutes: number): string {
  if (minutes % 1440 === 0) {
    const days = minutes / 1440;
    return days === 1 ? '1 dia' : `${days} dias`;
  }
  if (minutes % 60 === 0) {
    return `${minutes / 60} h`;
  }
  return `${minutes} min`;
}

export function sameOffsets(a: number[], b: number[]): boolean {
  return a.length === b.length && [...a].sort().join() === [...b].sort().join();
}
