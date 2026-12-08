import { useState, type FormEvent } from 'react';
import type {
  CreateTaskInput,
  RecurrenceInput,
  RecurrenceRule,
  RecurrenceScope,
  Task,
  TaskChanges,
} from '../lib/api.ts';
import { useApp } from '../lib/app-context.ts';
import { BellIcon } from './Icons.tsx';
import {
  ALL_DAY_OFFSETS,
  DEFAULT_PERSONAL_REMIND,
  MAX_REMINDERS,
  OFFSET_UNITS,
  PERSONAL_REMIND_PRESETS,
  REMIND_PRESETS,
  formatOffset,
  formatRecurrenceRule,
  offsetMinutes,
  sameOffsets,
} from '../lib/modules.ts';
import { utcToZonedInput, zonedToUtcIso } from '@camarada/shared';

const WEEKDAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

type Repeat = 'none' | 'daily' | 'weekly' | 'monthly';

interface FormState {
  title: string;
  description: string;
  assignee: string;
  dueDate: string;
  dueTime: string;
  priority: Task['priority'];
  effort: string;
  category: string;
  room: string;
  location: string;
  preparation: string;
  remind: number[];
  alertMode: Task['reminder_mode'];
  alertAtDue: boolean;
  allDay: boolean;
  repeat: Repeat;
  interval: string;
  weekdays: number[];
  dayOfMonth: string;
  repeatTime: string;
  scope: RecurrenceScope;
}

function initialState(
  task: Task | undefined,
  recurrence: RecurrenceRule | null | undefined,
  module: Task['module'],
  tz: string,
): FormState {
  const personal = module === 'personal';
  const due = task?.due_at ? utcToZonedInput(task.due_at, tz) : null;
  const isAllDay =
    personal &&
    task !== undefined &&
    due?.time === '23:59' &&
    task.reminder_mode === 'custom' &&
    !task.remind_at_due &&
    sameOffsets(task.remind_before_minutes, ALL_DAY_OFFSETS);
  const activeRule = recurrence?.is_active ? recurrence : null;
  return {
    title: task?.title ?? '',
    description: task?.description ?? '',
    assignee: task?.assigned_to_member_id ?? '',
    dueDate: due?.date ?? '',
    dueTime: isAllDay ? '' : (due?.time ?? ''),
    priority: task?.priority ?? 'normal',
    effort: task?.effort ? String(task.effort) : '',
    category: task?.category ?? '',
    room: task?.room ?? '',
    location: task?.location ?? '',
    preparation: task?.preparation ?? '',
    remind: isAllDay
      ? [...DEFAULT_PERSONAL_REMIND]
      : (task?.remind_before_minutes ?? (personal ? [...DEFAULT_PERSONAL_REMIND] : [])),
    alertMode: personal ? 'custom' : (task?.reminder_mode ?? 'default'),
    alertAtDue: isAllDay ? true : (task?.remind_at_due ?? true),
    allDay: isAllDay,
    repeat: activeRule ? activeRule.frequency : 'none',
    interval: String(activeRule?.interval_count ?? 1),
    weekdays: activeRule ? [...activeRule.by_weekday] : [],
    dayOfMonth: activeRule?.day_of_month ? String(activeRule.day_of_month) : '',
    repeatTime: activeRule ? activeRule.local_time.slice(0, 5) : '09:00',
    scope: 'this',
  };
}

function sameRecurrence(input: RecurrenceInput, rule: RecurrenceRule): boolean {
  const interval = input.interval ?? 1;
  if (input.frequency !== rule.frequency) return false;
  if (interval !== rule.interval_count) return false;
  if (input.localTime !== rule.local_time.slice(0, 5)) return false;
  if (input.frequency === 'weekly') {
    const a = [...(input.byWeekday ?? [])].sort((x, y) => x - y).join(',');
    const b = [...rule.by_weekday].sort((x, y) => x - y).join(',');
    return a === b;
  }
  if (input.frequency === 'monthly') {
    return input.dayOfMonth === rule.day_of_month;
  }
  return true;
}

export type TaskFormSubmit =
  | { kind: 'create'; input: CreateTaskInput }
  | {
      kind: 'update';
      changes: TaskChanges;
      recurrence?: RecurrenceInput;
      recurrenceScope?: RecurrenceScope;
      stopRecurrence?: boolean;
    };

/**
 * Formulário de criar/editar. Na edição, só envia os campos alterados. No módulo pessoal
 * (Agenda) não há responsável, esforço, categoria nem cômodo.
 */
export function TaskForm({
  task,
  recurrence,
  module = task?.module ?? 'home',
  onSubmit,
  onCancel,
}: {
  task?: Task;
  recurrence?: RecurrenceRule | null;
  module?: Task['module'];
  onSubmit: (data: TaskFormSubmit) => Promise<void>;
  onCancel: () => void;
}) {
  const { me, tz, text } = useApp();
  const [form, setForm] = useState(() => initialState(task, recurrence, module, tz));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [extra, setExtra] = useState({ amount: '', unit: 60 });
  const [extraError, setExtraError] = useState<string | null>(null);
  const editing = task !== undefined;
  const hasActiveRule = Boolean(recurrence?.is_active);
  const canEditRule = !editing || !hasActiveRule || form.scope === 'following';
  const personal = module === 'personal';
  const presets = personal ? PERSONAL_REMIND_PRESETS : REMIND_PRESETS;
  const remindOptions = [...new Set([...presets, ...form.remind])].sort((a, b) => a - b);
  const custom = personal || form.alertMode === 'custom';
  const hasSchedule = Boolean(form.dueDate) || form.repeat !== 'none' || hasActiveRule;
  const { reminders } = me.member;

  const prefParts = [
    ...(reminders.before_24h ? ['24 h antes'] : []),
    ...(reminders.due ? ['no prazo'] : []),
    ...(reminders.overdue ? ['diariamente se atrasar'] : []),
  ];
  const joinPt = (items: string[]) =>
    items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} e ${items.at(-1)}`;
  const prefDescription =
    prefParts.length > 0
      ? `Usa o que está ativo nas Preferências (${joinPt(prefParts)}) + os extras abaixo.`
      : 'Nenhum lembrete padrão ligado nas Preferências; valem só os extras abaixo.';

  const activeAlerts = (() => {
    if (personal && form.allDay) {
      return ['à meia-noite', 'às 8h'];
    }
    const offsets = [...form.remind].sort((a, b) => b - a).map((m) => `${formatOffset(m)} antes`);
    if (custom) {
      return [...offsets, ...(form.alertAtDue ? ['na hora do prazo'] : [])];
    }
    const items = [...offsets];
    if (reminders.before_24h && !form.remind.includes(1440)) items.push('24 h antes');
    if (reminders.due) items.push('no prazo');
    if (reminders.overdue) items.push('diariamente se atrasar');
    return items;
  })();

  const alertSummary = !hasSchedule
    ? 'Sem data ou repetição definida: nenhum aviso será enviado.'
    : activeAlerts.length > 0
      ? `Vai avisar: ${joinPt(activeAlerts)}.`
      : custom
        ? 'Nenhum aviso marcado: este item ficará em silêncio.'
        : 'Nenhum aviso ativo: os lembretes padrão estão desligados nas Preferências.';

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  function addExtraOffset() {
    const minutes = offsetMinutes(extra.amount, extra.unit);
    if (minutes === null) {
      setExtraError('Informe um aviso entre 5 minutos e 7 dias.');
      return;
    }
    if (form.remind.includes(minutes)) {
      setExtraError(null);
      return;
    }
    if (form.remind.length >= MAX_REMINDERS) {
      setExtraError(`No máximo ${MAX_REMINDERS} avisos antes do prazo.`);
      return;
    }
    setExtraError(null);
    set('remind', [...form.remind, minutes]);
    setExtra((e) => ({ ...e, amount: '' }));
  }

  function dueIso(): string | null | 'invalid' {
    if (!form.dueDate) {
      return form.dueTime ? 'invalid' : null;
    }
    const time = personal && form.allDay ? '23:59' : form.dueTime || '23:59';
    return zonedToUtcIso(form.dueDate, time, tz);
  }

  function buildRecurrenceInput(): RecurrenceInput | string {
    const interval = Number(form.interval || '1');
    if (!Number.isInteger(interval) || interval < 1 || interval > 12) {
      return 'Informe um intervalo entre 1 e 12.';
    }
    if (form.repeat === 'weekly' && form.weekdays.length === 0) {
      return 'Escolha ao menos um dia da semana.';
    }
    const day = Number(form.dayOfMonth);
    if (form.repeat === 'monthly' && !(day >= 1 && day <= 31)) {
      return 'Informe o dia do mês (1 a 31).';
    }
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(form.repeatTime)) {
      return 'Informe um horário válido para a repetição.';
    }
    return {
      frequency: form.repeat as Exclude<Repeat, 'none'>,
      ...(interval > 1 && { interval }),
      localTime: form.repeatTime,
      ...(form.repeat === 'weekly' && { byWeekday: [...form.weekdays].sort((a, b) => a - b) }),
      ...(form.repeat === 'monthly' && { dayOfMonth: day }),
    };
  }

  const ruleBeingChanged = (() => {
    if (!canEditRule) return false;
    if (!hasActiveRule) return form.repeat !== 'none';
    if (form.repeat === 'none') return false;
    const candidate = buildRecurrenceInput();
    return typeof candidate === 'string' || !recurrence || !sameRecurrence(candidate, recurrence);
  })();

  const showDueField =
    (!editing && form.repeat === 'none') ||
    (editing && (!canEditRule || form.repeat === 'none' || (hasActiveRule && !ruleBeingChanged)));

  function build(): TaskFormSubmit | string {
    const title = form.title.trim();
    if (!title) {
      return 'Informe o título.';
    }
    const due = showDueField ? dueIso() : null;
    if (due === 'invalid') {
      return 'Informe a data do prazo ou apague a hora.';
    }
    const hasDueOrRepeat = Boolean(due) || form.repeat !== 'none' || hasActiveRule;
    if (!personal && (form.remind.length > 0 || custom) && !hasDueOrRepeat) {
      return 'Os avisos precisam de um prazo. Informe a data ou volte os avisos para o padrão e desmarque-os.';
    }
    if (personal && form.allDay && !hasDueOrRepeat) {
      return 'O lembrete "No dia (dia todo)" precisa de uma data.';
    }
    const effort = form.effort ? Number(form.effort) : null;
    const effectiveRemind =
      personal && form.allDay ? [...ALL_DAY_OFFSETS] : [...form.remind].sort((a, b) => a - b);
    const effectiveAtDue = personal && form.allDay ? false : form.alertAtDue;

    if (!editing) {
      const input: CreateTaskInput = { title, priority: form.priority };
      if (personal) {
        input.module = 'personal';
        if (form.location.trim()) input.location = form.location.trim();
        if (form.preparation.trim()) input.preparation = form.preparation.trim();
      }
      if (form.description.trim()) input.description = form.description.trim();
      if (!personal) {
        input.assignedToMemberId = form.assignee || null;
        if (effort) input.effort = effort;
        if (form.category.trim()) input.category = form.category.trim();
        if (form.room.trim()) input.room = form.room.trim();
      }
      if (hasDueOrRepeat) {
        if (effectiveRemind.length > 0) input.remindBeforeMinutes = effectiveRemind;
        if (custom) {
          input.reminderMode = 'custom';
          input.remindAtDue = effectiveAtDue;
        }
      }
      if (form.repeat !== 'none') {
        if (due) {
          return 'Tarefa recorrente usa o horário da repetição, não um prazo. Apague o prazo.';
        }
        const built = buildRecurrenceInput();
        if (typeof built === 'string') return built;
        input.recurrence = built;
      } else if (due) {
        input.dueAt = due;
      }
      return { kind: 'create', input };
    }

    const changes: TaskChanges = {};
    const orNull = (s: string) => (s.trim() ? s.trim() : null);
    if (title !== task.title) changes.title = title;
    if (orNull(form.description) !== (task.description ?? null))
      changes.description = orNull(form.description);
    if (showDueField) {
      const oldDue = task.due_at ? new Date(task.due_at).getTime() : null;
      const newDue = due ? new Date(due).getTime() : null;
      if (oldDue !== newDue) changes.dueAt = due;
    }
    if (form.priority !== task.priority) changes.priority = form.priority;
    if (!sameOffsets(effectiveRemind, task.remind_before_minutes))
      changes.remindBeforeMinutes = effectiveRemind;
    if (form.alertMode !== task.reminder_mode) changes.reminderMode = form.alertMode;
    if (custom && effectiveAtDue !== task.remind_at_due) changes.remindAtDue = effectiveAtDue;
    if (personal) {
      if (orNull(form.location) !== (task.location ?? null))
        changes.location = orNull(form.location);
      if (orNull(form.preparation) !== (task.preparation ?? null))
        changes.preparation = orNull(form.preparation);
    } else {
      if ((form.assignee || null) !== task.assigned_to_member_id)
        changes.assignedToMemberId = form.assignee || null;
      if (effort !== task.effort) changes.effort = effort;
      if (orNull(form.category) !== (task.category ?? null))
        changes.category = orNull(form.category);
      if (orNull(form.room) !== (task.room ?? null)) changes.room = orNull(form.room);
    }

    let nextRecurrence: RecurrenceInput | undefined;
    let stopRecurrence: boolean | undefined;
    let recurrenceScope: RecurrenceScope | undefined;

    if (hasActiveRule) {
      recurrenceScope = form.scope;
      if (form.scope === 'following') {
        if (form.repeat === 'none') {
          stopRecurrence = true;
        } else {
          const built = buildRecurrenceInput();
          if (typeof built === 'string') return built;
          if (!recurrence || !sameRecurrence(built, recurrence)) {
            nextRecurrence = built;
          }
        }
      }
    } else if (form.repeat !== 'none') {
      const built = buildRecurrenceInput();
      if (typeof built === 'string') return built;
      nextRecurrence = built;
      if (task.recurrence_rule_id !== null) {
        recurrenceScope = 'following';
      }
    }

    return {
      kind: 'update',
      changes,
      ...(nextRecurrence && { recurrence: nextRecurrence }),
      ...(recurrenceScope && { recurrenceScope }),
      ...(stopRecurrence && { stopRecurrence }),
    };
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const result = build();
    if (typeof result === 'string') {
      setError(result);
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await onSubmit(result);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card task-form" onSubmit={submit} noValidate>
      <div className="field">
        <label htmlFor="tf-title">Título</label>
        <input
          id="tf-title"
          value={form.title}
          maxLength={200}
          required
          onChange={(e) => set('title', e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="tf-desc">
          {personal ? 'Observações (opcional)' : 'Descrição (opcional)'}
        </label>
        <textarea
          id="tf-desc"
          value={form.description}
          maxLength={2000}
          rows={3}
          onChange={(e) => set('description', e.target.value)}
        />
      </div>
      {personal && (
        <>
          <div className="field">
            <label htmlFor="tf-location">Local (opcional)</label>
            <input
              id="tf-location"
              value={form.location}
              maxLength={200}
              onChange={(e) => set('location', e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="tf-preparation">Levar / preparar (opcional)</label>
            <textarea
              id="tf-preparation"
              value={form.preparation}
              maxLength={500}
              rows={2}
              onChange={(e) => set('preparation', e.target.value)}
            />
          </div>
        </>
      )}
      <div className="field-row">
        {!personal && (
          <div className="field">
            <label htmlFor="tf-assignee">Responsável</label>
            <select
              id="tf-assignee"
              value={form.assignee}
              onChange={(e) => set('assignee', e.target.value)}
            >
              <option value="">{text.shared} (todos)</option>
              {me.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.display_name}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor="tf-priority">Prioridade</label>
          <select
            id="tf-priority"
            value={form.priority}
            onChange={(e) => set('priority', e.target.value as Task['priority'])}
          >
            <option value="low">Baixa</option>
            <option value="normal">Normal</option>
            <option value="high">Alta</option>
          </select>
        </div>
        {!personal && (
          <div className="field">
            <label htmlFor="tf-effort">Esforço</label>
            <select
              id="tf-effort"
              value={form.effort}
              onChange={(e) => set('effort', e.target.value)}
            >
              <option value="">Não informado</option>
              <option value="1">1 (leve)</option>
              <option value="2">2 (médio)</option>
              <option value="3">3 (pesado)</option>
            </select>
          </div>
        )}
      </div>

      {editing && hasActiveRule && (
        <fieldset>
          <legend>Alcance da edição</legend>
          <div className="alert-mode-grid" role="radiogroup" aria-label="Alcance da edição">
            <div className="alert-mode-card" onClick={() => set('scope', 'this')}>
              <input
                id="tf-scope-this"
                type="radio"
                name="tf-recurrence-scope"
                checked={form.scope === 'this'}
                aria-describedby="tf-scope-this-hint"
                onChange={() => set('scope', 'this')}
              />
              <span className="alert-mode-body">
                <label htmlFor="tf-scope-this">Só esta ocorrência</label>
                <span id="tf-scope-this-hint" className="muted">
                  Altera apenas esta vez (inclusive o prazo) sem mudar a regra de repetição.
                </span>
              </span>
            </div>
            <div className="alert-mode-card" onClick={() => set('scope', 'following')}>
              <input
                id="tf-scope-following"
                type="radio"
                name="tf-recurrence-scope"
                checked={form.scope === 'following'}
                aria-describedby="tf-scope-following-hint"
                onChange={() => set('scope', 'following')}
              />
              <span className="alert-mode-body">
                <label htmlFor="tf-scope-following">Esta e as próximas</label>
                <span id="tf-scope-following-hint" className="muted">
                  Aplica as mudanças às próximas repetições e permite alterar ou encerrar a regra.
                </span>
              </span>
            </div>
          </div>
        </fieldset>
      )}

      {showDueField && (
        <fieldset className="field-row">
          <legend>Prazo (opcional)</legend>
          <div className="field">
            <label htmlFor="tf-date">Data</label>
            <input
              id="tf-date"
              type="date"
              value={form.dueDate}
              onChange={(e) => set('dueDate', e.target.value)}
            />
          </div>
          {!(personal && form.allDay) && (
            <div className="field">
              <label htmlFor="tf-time">Hora</label>
              <input
                id="tf-time"
                type="time"
                value={form.dueTime}
                onChange={(e) => set('dueTime', e.target.value)}
              />
            </div>
          )}
          {(form.dueDate || form.dueTime) && (
            <button
              type="button"
              className="btn btn-link"
              onClick={() => setForm((f) => ({ ...f, dueDate: '', dueTime: '' }))}
            >
              Remover prazo
            </button>
          )}
        </fieldset>
      )}

      <fieldset>
        <legend>Repetição</legend>
        {editing && hasActiveRule && !canEditRule ? (
          <p className="muted">
            {recurrence ? formatRecurrenceRule(recurrence) : 'Série recorrente ativa.'} Para alterar
            ou encerrar a regra, escolha «Esta e as próximas».
          </p>
        ) : (
          <>
            <div className="field-row">
              <div className="field">
                <label htmlFor="tf-repeat">Repetir</label>
                <select
                  id="tf-repeat"
                  value={form.repeat}
                  onChange={(e) => set('repeat', e.target.value as Repeat)}
                >
                  <option value="none">
                    {editing && hasActiveRule ? 'Não repetir (encerrar série)' : 'Não repetir'}
                  </option>
                  <option value="daily">Todo dia</option>
                  <option value="weekly">Toda semana</option>
                  <option value="monthly">Todo mês</option>
                </select>
              </div>
              {form.repeat !== 'none' && (
                <>
                  <div className="field">
                    <label htmlFor="tf-repeat-interval">
                      A cada (
                      {form.repeat === 'daily'
                        ? 'dias'
                        : form.repeat === 'weekly'
                          ? 'semanas'
                          : 'meses'}
                      )
                    </label>
                    <input
                      id="tf-repeat-interval"
                      type="number"
                      min={1}
                      max={12}
                      value={form.interval}
                      onChange={(e) => set('interval', e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="tf-repeat-time">Horário</label>
                    <input
                      id="tf-repeat-time"
                      type="time"
                      value={form.repeatTime}
                      required
                      onChange={(e) => set('repeatTime', e.target.value)}
                    />
                  </div>
                </>
              )}
              {form.repeat === 'monthly' && (
                <div className="field">
                  <label htmlFor="tf-dom">Dia do mês</label>
                  <input
                    id="tf-dom"
                    type="number"
                    min={1}
                    max={31}
                    value={form.dayOfMonth}
                    onChange={(e) => set('dayOfMonth', e.target.value)}
                  />
                </div>
              )}
            </div>
            {form.repeat === 'weekly' && (
              <div className="weekday-picker" role="group" aria-label="Dias da semana">
                {WEEKDAYS.map((label, i) => (
                  <label key={label} className="chip-check">
                    <input
                      type="checkbox"
                      checked={form.weekdays.includes(i)}
                      onChange={(e) =>
                        set(
                          'weekdays',
                          e.target.checked
                            ? [...form.weekdays, i]
                            : form.weekdays.filter((d) => d !== i),
                        )
                      }
                    />
                    {label}
                  </label>
                ))}
              </div>
            )}
            {editing && ruleBeingChanged && (
              <p className="muted">
                O prazo desta ocorrência será recalculado para o próximo horário da nova regra.
              </p>
            )}
          </>
        )}
      </fieldset>

      <fieldset className="alerts-fieldset">
        <legend>{personal ? 'Lembretes no Telegram' : 'Avisos no Telegram'}</legend>
        {!hasSchedule && (
          <p className="alert-hint muted">
            Informe uma data em <strong>Prazo</strong> (ou escolha uma <strong>Repetição</strong>)
            para ativar os avisos.
          </p>
        )}

        {personal ? (
          <>
            <div className="alert-mode-grid" role="radiogroup" aria-label="Tipo de lembrete">
              <div className="alert-mode-card" onClick={() => set('allDay', false)}>
                <input
                  id="tf-personal-timed"
                  type="radio"
                  name="tf-personal-kind"
                  checked={!form.allDay}
                  aria-describedby="tf-personal-timed-hint"
                  onChange={() => set('allDay', false)}
                />
                <span className="alert-mode-body">
                  <label htmlFor="tf-personal-timed">Com horário</label>
                  <span id="tf-personal-timed-hint" className="muted">
                    Padrão: 1 h antes e na hora. Você pode marcar outras predefinições ou adicionar
                    outro horário.
                  </span>
                </span>
              </div>
              <div
                className="alert-mode-card"
                onClick={() => setForm((f) => ({ ...f, allDay: true, dueTime: '' }))}
              >
                <input
                  id="tf-personal-allday"
                  type="radio"
                  name="tf-personal-kind"
                  checked={form.allDay}
                  aria-describedby="tf-personal-allday-hint"
                  onChange={() => setForm((f) => ({ ...f, allDay: true, dueTime: '' }))}
                />
                <span className="alert-mode-body">
                  <label htmlFor="tf-personal-allday">No dia (dia todo)</label>
                  <span id="tf-personal-allday-hint" className="muted">
                    Para eventos sem horário fixo: envia um lembrete à meia-noite e outro às 8h da
                    manhã.
                  </span>
                </span>
              </div>
            </div>

            {!form.allDay && (
              <>
                <div className="alert-section">
                  <span className="alert-section-label">No momento do compromisso</span>
                  <div className="weekday-picker">
                    <label className="chip-check">
                      <input
                        type="checkbox"
                        checked={form.alertAtDue}
                        onChange={(e) => set('alertAtDue', e.target.checked)}
                      />
                      Na hora do prazo
                    </label>
                  </div>
                </div>

                <div className="alert-section">
                  <span className="alert-section-label">Avisar antes (até {MAX_REMINDERS})</span>
                  <div className="weekday-picker" role="group" aria-label="Avisar antes do prazo">
                    {remindOptions.map((minutes) => (
                      <label key={minutes} className="chip-check">
                        <input
                          type="checkbox"
                          checked={form.remind.includes(minutes)}
                          disabled={
                            !form.remind.includes(minutes) && form.remind.length >= MAX_REMINDERS
                          }
                          onChange={(e) =>
                            set(
                              'remind',
                              e.target.checked
                                ? [...form.remind, minutes]
                                : form.remind.filter((m) => m !== minutes),
                            )
                          }
                        />
                        {formatOffset(minutes)} antes
                      </label>
                    ))}
                  </div>
                </div>

                <div className="alert-section">
                  <span className="alert-section-label">Outro horário antes</span>
                  <div className="field-row field-row-end">
                    <div className="field">
                      <label htmlFor="tf-extra-amount">Quanto tempo antes</label>
                      <input
                        id="tf-extra-amount"
                        type="number"
                        min={1}
                        placeholder="Ex.: 2"
                        value={extra.amount}
                        onChange={(e) => setExtra((x) => ({ ...x, amount: e.target.value }))}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addExtraOffset();
                          }
                        }}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="tf-extra-unit">Unidade</label>
                      <select
                        id="tf-extra-unit"
                        value={extra.unit}
                        onChange={(e) => setExtra((x) => ({ ...x, unit: Number(e.target.value) }))}
                      >
                        {OFFSET_UNITS.map((u) => (
                          <option key={u.value} value={u.value}>
                            {u.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <button type="button" className="btn" onClick={addExtraOffset}>
                      Adicionar aviso
                    </button>
                  </div>
                  {extraError && (
                    <p className="form-error" role="alert">
                      {extraError}
                    </p>
                  )}
                </div>
              </>
            )}
          </>
        ) : (
          <>
            <div className="alert-mode-grid" role="radiogroup" aria-label="Quando avisar">
              <div className="alert-mode-card" onClick={() => set('alertMode', 'default')}>
                <input
                  id="tf-alert-default"
                  type="radio"
                  name="tf-alert-mode"
                  checked={!custom}
                  aria-describedby="tf-alert-default-hint"
                  onChange={() => set('alertMode', 'default')}
                />
                <span className="alert-mode-body">
                  <label htmlFor="tf-alert-default">Padrão das minhas Preferências</label>
                  <span id="tf-alert-default-hint" className="muted">
                    {prefDescription}
                  </span>
                </span>
              </div>
              <div className="alert-mode-card" onClick={() => set('alertMode', 'custom')}>
                <input
                  id="tf-alert-custom"
                  type="radio"
                  name="tf-alert-mode"
                  checked={custom}
                  aria-describedby="tf-alert-custom-hint"
                  onChange={() => set('alertMode', 'custom')}
                />
                <span className="alert-mode-body">
                  <label htmlFor="tf-alert-custom">Escolher para este item</label>
                  <span id="tf-alert-custom-hint" className="muted">
                    Ignora as Preferências (sem 24 h antes nem atraso diário) e dispara só o que
                    você marcar abaixo.
                  </span>
                </span>
              </div>
            </div>

            {custom && (
              <div className="alert-section">
                <span className="alert-section-label">No momento do prazo</span>
                <div className="weekday-picker">
                  <label className="chip-check">
                    <input
                      type="checkbox"
                      checked={form.alertAtDue}
                      onChange={(e) => set('alertAtDue', e.target.checked)}
                    />
                    Na hora do prazo
                  </label>
                </div>
              </div>
            )}

            <div className="alert-section">
              <span className="alert-section-label">
                {custom
                  ? `Avisar antes do prazo (até ${MAX_REMINDERS})`
                  : `Avisos extras antes do prazo (opcional, até ${MAX_REMINDERS})`}
              </span>
              <div className="weekday-picker" role="group" aria-label="Avisar antes do prazo">
                {remindOptions.map((minutes) => (
                  <label key={minutes} className="chip-check">
                    <input
                      type="checkbox"
                      checked={form.remind.includes(minutes)}
                      disabled={
                        !form.remind.includes(minutes) && form.remind.length >= MAX_REMINDERS
                      }
                      onChange={(e) =>
                        set(
                          'remind',
                          e.target.checked
                            ? [...form.remind, minutes]
                            : form.remind.filter((m) => m !== minutes),
                        )
                      }
                    />
                    {formatOffset(minutes)} antes
                  </label>
                ))}
              </div>
            </div>

            <div className="alert-section">
              <span className="alert-section-label">Adicionar outro horário antes do prazo</span>
              <div className="field-row field-row-end">
                <div className="field">
                  <label htmlFor="tf-extra-amount">Quanto tempo antes</label>
                  <input
                    id="tf-extra-amount"
                    type="number"
                    min={1}
                    placeholder="Ex.: 45"
                    value={extra.amount}
                    onChange={(e) => setExtra((x) => ({ ...x, amount: e.target.value }))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addExtraOffset();
                      }
                    }}
                  />
                </div>
                <div className="field">
                  <label htmlFor="tf-extra-unit">Unidade</label>
                  <select
                    id="tf-extra-unit"
                    value={extra.unit}
                    onChange={(e) => setExtra((x) => ({ ...x, unit: Number(e.target.value) }))}
                  >
                    {OFFSET_UNITS.map((u) => (
                      <option key={u.value} value={u.value}>
                        {u.label}
                      </option>
                    ))}
                  </select>
                </div>
                <button type="button" className="btn" onClick={addExtraOffset}>
                  Adicionar aviso
                </button>
              </div>
              {extraError && (
                <p className="form-error" role="alert">
                  {extraError}
                </p>
              )}
            </div>
          </>
        )}

        <p className="alert-summary" aria-live="polite">
          <BellIcon size={16} />
          <span>{alertSummary}</span>
        </p>
      </fieldset>

      {!personal && (
        <div className="field-row">
          <div className="field">
            <label htmlFor="tf-category">Categoria (opcional)</label>
            <input
              id="tf-category"
              value={form.category}
              maxLength={40}
              onChange={(e) => set('category', e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="tf-room">Cômodo (opcional)</label>
            <input
              id="tf-room"
              value={form.room}
              maxLength={40}
              onChange={(e) => set('room', e.target.value)}
            />
          </div>
        </div>
      )}

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {editing ? 'Salvar' : 'Criar'}
        </button>
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>
          Voltar
        </button>
      </div>
    </form>
  );
}
