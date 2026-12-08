import { useState, type FormEvent } from 'react';
import {
  errorText,
  outcomeUnknown,
  type HouseholdSettingsInput,
  type PersonaIntensity,
  type PreferencesInput,
  type TelegramLink,
} from '../lib/api.ts';
import { useApp } from '../lib/app-context.ts';

const INTENSITIES: { value: PersonaIntensity; label: string; hint: string }[] = [
  { value: 'full', label: 'Camarada completo', hint: 'Personagem inteiro, com piadas e miados.' },
  { value: 'light', label: 'Modo leve', hint: 'Vocabulário do Camarada, sem exagero.' },
  { value: 'off', label: 'Modo sério', hint: 'Textos diretos, sem piadas.' },
];

type ReminderKey = keyof NonNullable<PreferencesInput['reminders']>;

const hour = (hhmm: string) => (hhmm.endsWith(':00') ? `${Number(hhmm.slice(0, 2))}h` : hhmm);

export function PreferencesPage() {
  const { api, me, text, refresh } = useApp();
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { reminders } = me.member;
  const h = me.household;
  // Início igual ao fim = sem silêncio; aí a tarefa só com data avisa às 9h.
  const quiet = h.quiet_start !== h.quiet_end;
  const dateOnlyHour = quiet ? hour(h.quiet_end) : '9h';

  const REMINDERS: { key: ReminderKey; checked: boolean; label: string; hint: string }[] = [
    {
      key: 'due',
      checked: reminders.due,
      label: 'No prazo',
      hint: `na hora do prazo; tarefa só com data avisa às ${dateOnlyHour} do dia.`,
    },
    {
      key: 'overdue',
      checked: reminders.overdue,
      label: 'Atrasadas',
      hint:
        `uma vez por dia, às ${hour(h.overdue_reminder_time)}` +
        (h.overdue_reminder_days > 0 ? `, por até ${h.overdue_reminder_days} dias.` : '.'),
    },
    {
      key: 'before24h',
      checked: reminders.before_24h,
      label: '24 h antes',
      hint: 'um dia antes do prazo, para todos os itens no modo padrão.',
    },
  ];

  async function save(p: PreferencesInput) {
    setBusy(true);
    setStatus(null);
    try {
      await api.updatePreferences(p);
      setStatus('Preferência salva.');
      refresh();
    } catch (e) {
      if (outcomeUnknown(e)) {
        setStatus('Não consegui confirmar se a preferência foi salva. Confira a opção marcada.');
        refresh();
      } else {
        setStatus(`${errorText(e)} Nada foi alterado.`);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="pref-title">
      <h1 id="pref-title">{text.preferencesTitle}</h1>
      <p className="muted">
        Cada pessoa escolhe as suas; vale para o painel e, depois, para o bot.
      </p>

      <fieldset className="card" disabled={busy}>
        <legend>Personalidade</legend>
        {INTENSITIES.map((i) => (
          <label key={i.value} className="radio">
            <input
              type="radio"
              name="intensity"
              value={i.value}
              checked={me.member.persona_intensity === i.value}
              onChange={() => void save({ personaIntensity: i.value })}
            />
            <span>
              <strong>{i.label}</strong>
              <span className="muted"> — {i.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <fieldset className="card" disabled={busy}>
        <legend>Modo Aprendiz</legend>
        <label className="radio">
          <input
            type="checkbox"
            checked={me.member.guidance_mode === 'guided'}
            onChange={(e) => void save({ guidanceMode: e.target.checked ? 'guided' : 'normal' })}
          />
          <span>
            <strong>Ativado</strong>
            <span className="muted"> — dicas e tutorial guiado no bot.</span>
          </span>
        </label>
      </fieldset>

      <TelegramSection />

      <fieldset className="card" disabled={busy}>
        <legend>Lembretes no Telegram</legend>
        <p className="muted">
          Estes são seus avisos padrão: valem para qualquer item com prazo, exceto quando você
          escolher avisos específicos no próprio item.
        </p>
        {!me.member.telegram_linked && (
          <p className="alert-hint muted">Vincule o Telegram acima para receber os lembretes.</p>
        )}
        {REMINDERS.map((r) => (
          <label key={r.key} className="radio">
            <input
              type="checkbox"
              checked={r.checked}
              onChange={(e) => void save({ reminders: { [r.key]: e.target.checked } })}
            />
            <span>
              <strong>{r.label}</strong>
              <span className="muted"> — {r.hint}</span>
            </span>
          </label>
        ))}
        <p className="muted">
          {quiet
            ? `Silêncio das ${hour(h.quiet_start)} às ${hour(h.quiet_end)}: nenhum lembrete sai nesse horário.`
            : 'Sem horário de silêncio: os lembretes saem a qualquer hora.'}{' '}
          Tarefas coletivas lembram as duas pessoas.
        </p>
      </fieldset>

      <SummariesSection />

      <HouseholdSettingsSection />

      <p role="status" aria-live="polite">
        {status}
      </p>
    </section>
  );
}

const SUMMARY_WEEKDAYS = [
  { value: 0, label: 'Domingo' },
  { value: 1, label: 'Segunda-feira' },
  { value: 2, label: 'Terça-feira' },
  { value: 3, label: 'Quarta-feira' },
  { value: 4, label: 'Quinta-feira' },
  { value: 5, label: 'Sexta-feira' },
  { value: 6, label: 'Sábado' },
];

function SummariesSection() {
  const { api, me, refresh } = useApp();
  const s = me.member.summaries;
  const h = me.household;
  const quiet = h.quiet_start !== h.quiet_end;
  const [dailyEnabled, setDailyEnabled] = useState(s.daily_enabled);
  const [dailyTime, setDailyTime] = useState(s.daily_time);
  const [weeklyEnabled, setWeeklyEnabled] = useState(s.weekly_enabled);
  const [weeklyDay, setWeeklyDay] = useState(String(s.weekly_day));
  const [weeklyTime, setWeeklyTime] = useState(s.weekly_time);
  const [agendaEnabled, setAgendaEnabled] = useState(s.agenda_enabled);
  const [agendaTime, setAgendaTime] = useState(s.agenda_time);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setStatus(null);
    setError(null);
    try {
      await api.updatePreferences({
        summaries: {
          dailyEnabled,
          dailyTime,
          weeklyEnabled,
          weeklyDay: Number(weeklyDay),
          weeklyTime,
          agendaEnabled,
          agendaTime,
        },
      });
      setStatus('Resumos automáticos salvos.');
      refresh();
    } catch (err) {
      if (outcomeUnknown(err)) {
        setError('Não consegui confirmar se os resumos foram salvos. Confira as opções.');
        refresh();
      } else {
        setError(`${errorText(err)} Nada foi alterado.`);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)}>
      <fieldset className="card" disabled={busy}>
        <legend>Resumos automáticos no Telegram</legend>
        <p className="muted">
          Receba um panorama das tarefas da casa no horário que preferir (fuso {h.timezone}).
          {quiet
            ? ` Se o horário cair no silêncio (${hour(h.quiet_start)}–${hour(h.quiet_end)}), o envio espera o fim do silêncio.`
            : ''}
        </p>
        {!me.member.telegram_linked && (
          <p className="alert-hint muted">Vincule o Telegram acima para receber os resumos.</p>
        )}
        <label className="radio">
          <input
            type="checkbox"
            checked={dailyEnabled}
            onChange={(e) => setDailyEnabled(e.target.checked)}
          />
          <span>
            <strong>Resumo diário</strong>
            <span className="muted"> — tarefas de hoje, atrasadas e total pendente.</span>
          </span>
        </label>
        {dailyEnabled && (
          <div className="field-row">
            <div className="field">
              <label htmlFor="pref-daily-summary-time">Horário do resumo diário</label>
              <input
                id="pref-daily-summary-time"
                type="time"
                value={dailyTime}
                onChange={(e) => setDailyTime(e.target.value)}
                required
              />
            </div>
          </div>
        )}
        <label className="radio">
          <input
            type="checkbox"
            checked={weeklyEnabled}
            onChange={(e) => setWeeklyEnabled(e.target.checked)}
          />
          <span>
            <strong>Resumo semanal</strong>
            <span className="muted"> — balanço dos últimos 7 dias e próximos vencimentos.</span>
          </span>
        </label>
        {weeklyEnabled && (
          <div className="field-row">
            <div className="field">
              <label htmlFor="pref-weekly-summary-day">Dia do resumo semanal</label>
              <select
                id="pref-weekly-summary-day"
                value={weeklyDay}
                onChange={(e) => setWeeklyDay(e.target.value)}
              >
                {SUMMARY_WEEKDAYS.map((d) => (
                  <option key={d.value} value={d.value}>
                    {d.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="pref-weekly-summary-time">Horário do resumo semanal</label>
              <input
                id="pref-weekly-summary-time"
                type="time"
                value={weeklyTime}
                onChange={(e) => setWeeklyTime(e.target.value)}
                required
              />
            </div>
          </div>
        )}
        <label className="radio">
          <input
            type="checkbox"
            checked={agendaEnabled}
            onChange={(e) => setAgendaEnabled(e.target.checked)}
          />
          <span>
            <strong>Agenda pessoal do dia</strong>
            <span className="muted">
              {' '}
              — seus compromissos pendentes do dia, enviados só para você.
            </span>
          </span>
        </label>
        {agendaEnabled && (
          <div className="field-row">
            <div className="field">
              <label htmlFor="pref-daily-agenda-time">Horário da agenda do dia</label>
              <input
                id="pref-daily-agenda-time"
                type="time"
                value={agendaTime}
                onChange={(e) => setAgendaTime(e.target.value)}
                required
              />
            </div>
          </div>
        )}
        <div className="actions">
          <button type="submit" className="btn btn-primary">
            Salvar resumos
          </button>
        </div>
        {status && (
          <p role="status" aria-live="polite">
            {status}
          </p>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </fieldset>
    </form>
  );
}

function HouseholdSettingsSection() {
  const { api, me, refresh } = useApp();
  const h = me.household;
  const initiallyQuiet = h.quiet_start !== h.quiet_end;
  const [quietEnabled, setQuietEnabled] = useState(initiallyQuiet);
  const [quietStart, setQuietStart] = useState(initiallyQuiet ? h.quiet_start : '22:00');
  const [quietEnd, setQuietEnd] = useState(initiallyQuiet ? h.quiet_end : '08:00');
  const [overdueTime, setOverdueTime] = useState(h.overdue_reminder_time);
  const [overdueDays, setOverdueDays] = useState(String(h.overdue_reminder_days));
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const days = Number(overdueDays);
    if (!Number.isInteger(days) || days < 0 || days > 365) {
      setError('Informe os dias de atraso entre 0 e 365.');
      return;
    }
    const payload: HouseholdSettingsInput = {
      quietStart: quietEnabled ? quietStart : '00:00',
      quietEnd: quietEnabled ? quietEnd : '00:00',
      overdueReminderTime: overdueTime,
      overdueReminderDays: days,
    };
    setBusy(true);
    setStatus(null);
    setError(null);
    try {
      await api.updateHouseholdSettings(payload);
      setStatus('Ajustes da casa salvos.');
      refresh();
    } catch (err) {
      if (outcomeUnknown(err)) {
        setError('Não consegui confirmar se os ajustes da casa foram salvos. Confira os valores.');
        refresh();
      } else {
        setError(`${errorText(err)} Nada foi alterado.`);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)}>
      <fieldset className="card" disabled={busy}>
        <legend>Ajustes da casa</legend>
        <p className="muted">Vale para todas as pessoas da casa ({h.name}).</p>
        <label className="radio">
          <input
            type="checkbox"
            checked={quietEnabled}
            onChange={(e) => setQuietEnabled(e.target.checked)}
          />
          <span>
            <strong>Horário de silêncio</strong>
            <span className="muted"> — pausa lembretes no intervalo escolhido.</span>
          </span>
        </label>
        {quietEnabled && (
          <div className="field-row">
            <div className="field">
              <label htmlFor="pref-quiet-start">Início do silêncio</label>
              <input
                id="pref-quiet-start"
                type="time"
                value={quietStart}
                onChange={(e) => setQuietStart(e.target.value)}
                required
              />
            </div>
            <div className="field">
              <label htmlFor="pref-quiet-end">Fim do silêncio</label>
              <input
                id="pref-quiet-end"
                type="time"
                value={quietEnd}
                onChange={(e) => setQuietEnd(e.target.value)}
                required
              />
            </div>
          </div>
        )}
        <div className="field-row">
          <div className="field">
            <label htmlFor="pref-overdue-time">Lembrete diário de atrasadas</label>
            <input
              id="pref-overdue-time"
              type="time"
              value={overdueTime}
              onChange={(e) => setOverdueTime(e.target.value)}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="pref-overdue-days">Dias de atraso (0 = sem limite)</label>
            <input
              id="pref-overdue-days"
              type="number"
              min={0}
              max={365}
              value={overdueDays}
              onChange={(e) => setOverdueDays(e.target.value)}
              required
            />
          </div>
        </div>
        <div className="actions">
          <button type="submit" className="btn btn-primary">
            Salvar ajustes da casa
          </button>
        </div>
        {status && (
          <p role="status" aria-live="polite">
            {status}
          </p>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </fieldset>
    </form>
  );
}

function TelegramSection() {
  const { api, me, refresh } = useApp();
  const [link, setLink] = useState<TelegramLink | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const linked = me.member.telegram_linked;

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset className="card" disabled={busy}>
      <legend>Telegram</legend>
      {linked ? (
        <>
          <p>Seu Telegram está vinculado. Converse com o bot por lá.</p>
          <button
            type="button"
            className="btn"
            onClick={() =>
              void run(async () => {
                await api.unlinkTelegram();
                setLink(null);
                refresh();
              })
            }
          >
            Desvincular
          </button>
        </>
      ) : (
        <>
          <p className="muted">
            Gere um código e envie ao bot no Telegram. O código vale por 15 minutos e só pode ser
            usado uma vez.
          </p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void run(async () => setLink(await api.createTelegramLink()))}
          >
            Gerar código
          </button>
          {link && (
            <p role="status">
              Envie ao bot: <strong>/start {link.code}</strong>
              {link.link && (
                <>
                  {' '}
                  ou{' '}
                  <a href={link.link} target="_blank" rel="noreferrer noopener">
                    abra o bot com o código já preenchido
                  </a>
                </>
              )}
              .
            </p>
          )}
        </>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}
