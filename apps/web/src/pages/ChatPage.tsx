import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Mascot } from '../components/Mascot.tsx';
import { errorText, outcomeUnknown, type AssistantQuickAction } from '../lib/api.ts';
import { useApp } from '../lib/app-context.ts';
import { navigate, useSearch } from '../lib/router.tsx';

interface Message {
  id: number;
  from: 'me' | 'bot';
  text: string;
  actions?: AssistantQuickAction[][];
  /** Reenvio com a mesma Idempotency-Key quando a resposta se perdeu. */
  retry?: { text: string; key: string };
}

/** Conversa de teste com o assistente. As mensagens ficam só nesta tela (não são gravadas). */
export function ChatPage() {
  const { api, text, intensity, refresh } = useApp();
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLLIElement>(null);
  const nextId = useRef(0);
  const autoSent = useRef(false);
  const autoSend = useSearch().get('enviar');

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [messages]);

  async function sendText(msg: string, reuseKey?: string) {
    const key = reuseKey ?? crypto.randomUUID();
    const add = (
      from: Message['from'],
      body: string,
      extra?: { actions?: AssistantQuickAction[][]; retry?: { text: string; key: string } },
    ) =>
      setMessages((list) => [
        // Botões valem só na última mensagem: ao responder, os anteriores saem.
        ...list.map(({ actions: _old, retry: _oldRetry, ...rest }) => rest),
        {
          id: nextId.current++,
          from,
          text: body,
          ...(extra?.actions && { actions: extra.actions }),
          ...(extra?.retry && { retry: extra.retry }),
        },
      ]);
    if (!reuseKey) add('me', msg);
    setBusy(true);
    try {
      const r = await api.assistant(msg, key);
      add('bot', r.reply, { ...(r.actions && { actions: r.actions }) });
      if (r.changed) refresh();
    } catch (err) {
      if (outcomeUnknown(err)) {
        add(
          'bot',
          'Não sei se sua mensagem foi processada: a resposta não chegou. Você pode reenviar com segurança sem duplicar a ação.',
          { retry: { text: msg, key } },
        );
        refresh();
      } else {
        add('bot', `Não consegui processar a mensagem. ${errorText(err)} Nada foi alterado.`);
      }
    } finally {
      setBusy(false);
    }
  }

  // Atalhos como o da página "Primeiros passos" abrem a conversa já com a mensagem enviada, uma vez.
  useEffect(() => {
    if (!autoSend || autoSent.current) return;
    autoSent.current = true;
    navigate('/conversar', true);
    void sendText(autoSend.slice(0, 1000));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoSend]);

  async function send(e: FormEvent) {
    e.preventDefault();
    const msg = draft.trim();
    if (!msg || busy) return;
    setDraft('');
    await sendText(msg);
  }

  return (
    <section aria-labelledby="chat-title" className="chat">
      <h1 id="chat-title">{text.chatTitle}</h1>
      <p className="muted">{text.chatIntro}</p>
      <ol className="chat-log" aria-live="polite">
        {messages.length === 0 && (
          <li className="chat-empty">
            {intensity !== 'off' && <Mascot size={64} framed />}
            <p className="muted">
              Mande uma mensagem abaixo para testar comandos, criar lembretes ou consultar tarefas.
            </p>
          </li>
        )}
        {messages.map((m) => (
          <li key={m.id} className={`chat-row chat-row-${m.from}`}>
            {m.from === 'bot' && intensity !== 'off' && (
              <Mascot size={30} framed className="chat-avatar" />
            )}
            <div className={`chat-msg chat-${m.from}`}>
              <span className="sr-only">{m.from === 'me' ? 'Você: ' : 'Resposta: '}</span>
              <div className="chat-text">{m.text}</div>
              {m.actions && m.actions.length > 0 && (
                <div className="chat-actions">
                  {m.actions.map((row, rIdx) => (
                    <div key={rIdx} className="chat-actions-row">
                      {row.map((a) => (
                        <button
                          key={`${a.label}:${a.text}`}
                          type="button"
                          className="btn"
                          disabled={busy}
                          onClick={() => void sendText(a.text)}
                        >
                          {a.label}
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
              )}
              {m.retry && (
                <div className="chat-actions">
                  <div className="chat-actions-row">
                    <button
                      type="button"
                      className="btn btn-ghost chat-action-btn"
                      disabled={busy}
                      onClick={() => {
                        if (m.retry) void sendText(m.retry.text, m.retry.key);
                      }}
                    >
                      Reenviar
                    </button>
                  </div>
                </div>
              )}
            </div>
          </li>
        ))}
        <li ref={endRef} aria-hidden="true" />
      </ol>
      <form className="chat-form" onSubmit={send}>
        <label htmlFor="chat-input" className="sr-only">
          Mensagem
        </label>
        <input
          id="chat-input"
          value={draft}
          maxLength={1000}
          autoComplete="off"
          placeholder="Escreva aqui…"
          onChange={(e) => setDraft(e.target.value)}
        />
        <button type="submit" className="btn btn-primary" disabled={busy || !draft.trim()}>
          Enviar
        </button>
      </form>
    </section>
  );
}
