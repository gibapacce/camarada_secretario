import {
  failureMessage,
  isNoop,
  panelText,
  resultMessage,
  type MessageFormat,
  type PanelEvent,
} from '@camarada/persona';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Mascot } from './components/Mascot.tsx';
import { ThemeToggle } from './components/ThemeToggle.tsx';
import {
  ApiError,
  errorText,
  outcomeUnknown,
  type Api,
  type TaskResult,
  type UndoTarget,
} from './lib/api.ts';
import {
  AppContext,
  useApp,
  useLoad,
  type ActionOptions,
  type AppContextValue,
} from './lib/app-context.ts';
import type { AuthPort } from './lib/auth.ts';
import { Link, usePath } from './lib/router.tsx';
import { CalendarPage } from './pages/CalendarPage.tsx';
import { AgendaPage } from './pages/AgendaPage.tsx';
import { ChatPage, clearChatSessions } from './pages/ChatPage.tsx';
import { GetStartedPage, OnboardingTutorialModal } from './pages/GetStartedPage.tsx';
import { NewTaskPage } from './pages/NewTaskPage.tsx';
import { PreferencesPage } from './pages/PreferencesPage.tsx';
import { SummaryPage } from './pages/SummaryPage.tsx';
import { TaskDetailsPage } from './pages/TaskDetailsPage.tsx';
import { TasksPage } from './pages/TasksPage.tsx';

export interface Services {
  auth: AuthPort;
  api: Api;
}

export function App({ services }: { services: Services | null }) {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);

  useEffect(() => services?.auth.subscribe(setSignedIn), [services]);

  if (!services) {
    return (
      <main className="center">
        <p role="alert">
          Painel sem configuração do Supabase (VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY).
        </p>
      </main>
    );
  }
  if (signedIn === null) {
    return (
      <main className="center" aria-busy="true">
        <Mascot size={80} framed className="mascot-loading" />
      </main>
    );
  }
  return signedIn ? <Shell services={services} /> : <Login auth={services.auth} />;
}

function Login({ auth }: { auth: AuthPort }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    const result = await auth.signIn(
      String(data.get('email') ?? ''),
      String(data.get('password') ?? ''),
    );
    setBusy(false);
    setError(result.error);
  }

  return (
    <main className="center">
      <form className="card login" onSubmit={submit}>
        <Mascot size={92} framed />
        <div className="login-head">
          <h1>Camarada Ho Chi Miau</h1>
          <p className="muted login-subtitle">Organização da casa e agenda pessoal</p>
        </div>
        <div className="field">
          <label htmlFor="email">E-mail</label>
          <input id="email" name="email" type="email" autoComplete="username" required />
        </div>
        <div className="field">
          <label htmlFor="password">Senha</label>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
          />
        </div>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn btn-primary" disabled={busy}>
          Entrar
        </button>
      </form>
    </main>
  );
}

interface Toast {
  id: number;
  message: string;
  kind: 'ok' | 'error';
  undoable: boolean;
  undoTarget?: UndoTarget;
  /** Reenvio com a mesma Idempotency-Key após perda de resposta, sem duplicar a ação. */
  retry?: () => void;
}

function Shell({ services }: { services: Services }) {
  const { api, auth } = services;
  const [version, setVersion] = useState(0);
  const [toast, setToast] = useState<Toast | null>(null);
  const [pending, setPending] = useState(false);
  const [tutorialDismissed, setTutorialDismissed] = useState(false);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  const loadMe = useCallback(() => {
    void version;
    return api.me();
  }, [api, version]);
  const { data: me, error: meError } = useLoad(loadMe);

  useEffect(() => {
    if (meError instanceof ApiError && meError.status === 401) {
      void auth.signOut();
    }
  }, [meError, auth]);

  useEffect(() => {
    if (!toast || toast.retry) return;
    const timer = window.setTimeout(() => setToast((t) => (t?.id === toast.id ? null : t)), 10_000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const intensity = me?.member.persona_intensity ?? 'full';

  const format = useMemo<MessageFormat | null>(() => {
    if (!me) return null;
    const shared = panelText(me.member.persona_intensity).shared;
    const names = new Map(me.members.map((m) => [m.id, m.display_name]));
    return {
      tz: me.household.timezone,
      memberName: (id) => (id ? (names.get(id) ?? 'Ex-membro') : shared),
    };
  }, [me]);

  const runAction = useCallback(
    async (
      fn: (key: string) => Promise<TaskResult>,
      event: PanelEvent,
      options: ActionOptions = {},
    ) => {
      const execute = async (key: string): Promise<void> => {
        setPending(true);
        try {
          const result = await fn(key);
          if (result.ok && format) {
            const before = options.title ? { title: options.title } : undefined;
            const canUndo = options.undoable === true && !isNoop(result.event);
            setToast({
              id: Date.now(),
              kind: 'ok',
              message: resultMessage(event, result, intensity, format, before),
              // Sem mudança, "Desfazer" reverteria outra ação.
              undoable: canUndo,
              ...(canUndo && {
                undoTarget: {
                  taskId: result.task.id,
                  expectedUpdatedAt: result.task.updated_at,
                },
              }),
            });
          }
          options.onDone?.(result);
          refresh();
        } catch (e) {
          const uncertain = outcomeUnknown(e);
          setToast({
            id: Date.now(),
            kind: 'error',
            message: failureMessage(intensity, {
              event,
              ...(options.title && { title: options.title }),
              code: e instanceof ApiError ? e.code : 'unexpected_error',
              uncertain,
            }),
            undoable: false,
            ...(uncertain && { retry: () => void execute(key) }),
          });
          // Mostrar o estado real para a pessoa conferir antes de repetir.
          if (uncertain) refresh();
          if (e instanceof ApiError && e.status === 401) void auth.signOut();
        } finally {
          setPending(false);
        }
      };
      await execute(crypto.randomUUID());
    },
    [intensity, format, refresh, auth],
  );

  const ctx = useMemo<AppContextValue | null>(() => {
    if (!me || !format) return null;
    const text = panelText(me.member.persona_intensity);
    return {
      api,
      me,
      text,
      intensity: me.member.persona_intensity,
      tz: me.household.timezone,
      version,
      refresh,
      memberName: format.memberName,
      pending,
      runAction,
    };
  }, [api, me, format, version, refresh, runAction, pending]);

  if (!ctx) {
    const notMember = meError instanceof ApiError && meError.code === 'not_a_member';
    return (
      <main className="center">
        {meError !== undefined ? (
          <div className="card">
            <p role="alert">{errorText(meError)}</p>
            <div className="actions">
              {!notMember && (
                <button type="button" className="btn" onClick={refresh}>
                  Tentar de novo
                </button>
              )}
              <button type="button" className="btn" onClick={() => void auth.signOut()}>
                Sair
              </button>
            </div>
          </div>
        ) : (
          <div aria-busy="true">
            <Mascot size={80} framed className="mascot-loading" />
          </div>
        )}
      </main>
    );
  }

  const signOut = () => {
    clearChatSessions();
    void auth.signOut();
  };

  return (
    <AppContext.Provider value={ctx}>
      <div className="app" data-intensity={ctx.intensity}>
        <a href="#conteudo" className="skip-link">
          Pular para o conteúdo
        </a>
        <header className="topbar">
          <Link to="/" className="brand">
            {ctx.intensity !== 'off' && <Mascot size={40} framed />}
            <span>
              <span className="brand-name">
                {ctx.intensity === 'off' ? 'Tarefas da casa' : 'Camarada Ho Chi Miau'}
              </span>
              <span className="brand-house">{ctx.me.household.name}</span>
            </span>
          </Link>
          <TopMenu onSignOut={signOut} />
        </header>
        <main id="conteudo" tabIndex={-1}>
          <Routes />
        </main>
        <OnboardingTutorialModal
          open={ctx.me.member.tutorial_step === 0 && !tutorialDismissed}
          auto
          onClose={() => setTutorialDismissed(true)}
        />
        <div className="toast-region" role="status" aria-live="polite">
          {toast && (
            <div className={`toast toast-${toast.kind}`}>
              <span className="toast-message">{toast.message}</span>
              {toast.undoable && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={pending}
                  onClick={() => {
                    const target = toast.undoTarget;
                    setToast(null);
                    void runAction((key) => api.undo(key, target), 'undone');
                  }}
                >
                  Desfazer
                </button>
              )}
              {toast.retry && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={pending}
                  onClick={() => {
                    const retry = toast.retry;
                    setToast(null);
                    retry?.();
                  }}
                >
                  Reenviar
                </button>
              )}
              <button
                type="button"
                className="btn btn-ghost"
                aria-label="Fechar aviso"
                onClick={() => setToast(null)}
              >
                ×
              </button>
            </div>
          )}
        </div>
      </div>
    </AppContext.Provider>
  );
}

/** Em telas pequenas vira menu hambúrguer; fecha sozinho ao trocar de página. */
function TopMenu({ onSignOut }: { onSignOut: () => void }) {
  const path = usePath();
  // Guarda a rota em que o menu foi aberto: navegar já o fecha, sem efeito extra.
  const [openAt, setOpenAt] = useState<string | null>(null);
  const open = openAt === path;
  const close = () => setOpenAt(null);
  const toggleRef = useRef<HTMLButtonElement>(null);

  return (
    <>
      <button
        ref={toggleRef}
        type="button"
        className="btn btn-ghost menu-toggle"
        aria-expanded={open}
        aria-controls="menu-principal"
        aria-label={open ? 'Fechar menu' : 'Abrir menu'}
        onClick={() => setOpenAt(open ? null : path)}
      >
        <span className={`menu-icon${open ? ' is-open' : ''}`} aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
      </button>
      <div
        id="menu-principal"
        className={`topbar-menu${open ? ' is-open' : ''}`}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && open) {
            close();
            toggleRef.current?.focus();
          }
        }}
      >
        <Nav onNavigate={close} />
        <div className="topbar-actions">
          <ThemeToggle />
          <button type="button" className="btn btn-ghost topbar-signout" onClick={onSignOut}>
            Sair
          </button>
        </div>
      </div>
    </>
  );
}

function Nav({ onNavigate }: { onNavigate: () => void }) {
  const path = usePath();
  const { text } = useApp();
  const items = [
    { to: '/', label: text.nav.summary, active: path === '/' },
    { to: '/tarefas', label: text.nav.tasks, active: path.startsWith('/tarefas') },
    { to: '/agenda', label: text.nav.agenda, active: path.startsWith('/agenda') },
    { to: '/calendario', label: text.nav.calendar, active: path.startsWith('/calendario') },
    { to: '/conversar', label: text.nav.chat, active: path.startsWith('/conversar') },
    {
      to: '/primeiros-passos',
      label: text.nav.start,
      active: path.startsWith('/primeiros-passos'),
    },
    { to: '/preferencias', label: text.nav.preferences, active: path.startsWith('/preferencias') },
  ];
  return (
    <nav aria-label="Principal">
      <ul className="nav">
        {items.map((i) => (
          <li key={i.to}>
            <Link to={i.to} aria-current={i.active ? 'page' : undefined} onClick={onNavigate}>
              {i.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function Routes() {
  const path = usePath();
  if (path === '/') return <SummaryPage />;
  if (path === '/tarefas') return <TasksPage />;
  if (path === '/tarefas/nova') return <NewTaskPage />;
  const task = /^\/(?:tarefas|agenda)\/([0-9a-f-]{36})$/i.exec(path);
  if (task?.[1]) return <TaskDetailsPage key={task[1]} id={task[1]} />;
  if (path === '/agenda') return <AgendaPage />;
  if (path === '/agenda/nova') return <NewTaskPage module="personal" />;
  if (path === '/calendario') return <CalendarPage />;
  if (path === '/conversar') return <ChatPage />;
  if (path === '/primeiros-passos') return <GetStartedPage />;
  if (path === '/preferencias') return <PreferencesPage />;
  return (
    <section>
      <h1>Página não encontrada</h1>
      <Link to="/">Voltar ao início</Link>
    </section>
  );
}
