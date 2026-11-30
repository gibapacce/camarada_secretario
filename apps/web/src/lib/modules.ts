import type { Task } from './api.ts';

/** Casa e Agenda (itens pessoais) têm áreas e URLs separadas, com os mesmos detalhes. */
export function basePath(module: Task['module']): '/tarefas' | '/agenda' {
  return module === 'personal' ? '/agenda' : '/tarefas';
}

/** Antecedências oferecidas no formulário, em minutos (o banco aceita de 5 a 10080). */
export const REMIND_PRESETS = [15, 60, 180, 1440, 2880];
export const MAX_REMINDERS = 3;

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
