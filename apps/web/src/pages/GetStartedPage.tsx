import { useState, type ComponentType } from 'react';
import {
  CalendarIcon,
  CheckCircleIcon,
  CheckIcon,
  ClipboardListIcon,
  CopyIcon,
  HomeIcon,
  LayersIcon,
  SlidersIcon,
} from '../components/Icons.tsx';
import { Mascot } from '../components/Mascot.tsx';
import { Modal } from '../components/Modal.tsx';
import { useApp } from '../lib/app-context.ts';
import { Link } from '../lib/router.tsx';

interface Topic {
  icon: ComponentType<{ size?: number; className?: string }>;
  tone?: 'agenda' | 'home';
  title: string;
  hint?: string;
  examples: string[];
}

const TOPICS: Topic[] = [
  {
    icon: CalendarIcon,
    tone: 'agenda',
    title: 'Agenda pessoal (só você vê)',
    hint: 'Compromissos e lembretes privados; nunca aparecem para a outra pessoa.',
    examples: [
      'Me lembra de ir ao dentista quinta às 15h',
      'Me lembra de pagar o IPTU dia 10 às 9h e me avisa 1 dia antes',
      'Agendar reunião sexta às 14h',
      '/agenda',
    ],
  },
  {
    icon: HomeIcon,
    tone: 'home',
    title: 'Tarefas da casa (compartilhadas)',
    hint: 'Ficam visíveis para os dois e podem ter responsável e prioridade.',
    examples: [
      'Nova tarefa: lavar a louça amanhã às 20h',
      'Nova tarefa: trocar o filtro, pros dois, urgente',
      'Anota: comprar ração pra Deise',
    ],
  },
  {
    icon: LayersIcon,
    title: 'Vários de uma vez',
    hint: 'Mande até 10 lembretes ou tarefas numa mesma mensagem; você revisa todos antes de salvar.',
    examples: ['Me lembra de tomar remédio às 9h, ligar pro banco às 14h e pagar a luz de noite'],
  },
  {
    icon: ClipboardListIcon,
    title: 'Ver o que falta',
    examples: [
      'O que falta fazer?',
      '/hoje',
      'O que está atrasado?',
      'O que vence esta semana?',
      'Quais tarefas estão comigo?',
    ],
  },
  {
    icon: CheckCircleIcon,
    title: 'Concluir e corrigir',
    hint: 'Depois de qualquer lista, você pode usar o número do item.',
    examples: ['Feito 1', 'Concluí a louça', 'Adiar louça para sexta', 'Desfazer'],
  },
  {
    icon: SlidersIcon,
    title: 'Resumo, ajuda e tom',
    examples: ['Resumo', 'Ajuda', 'Modo sério', 'Modo camarada'],
  },
];

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <button
      type="button"
      className="btn btn-ghost btn-copy"
      aria-label={`Copiar: ${value}`}
      onClick={() => void copy()}
    >
      {copied ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
      <span>{copied ? 'Copiado!' : 'Copiar'}</span>
    </button>
  );
}

interface TutorialStep {
  title: string;
  summary: string;
  bullets: string[];
  cta?: { label: string; to: string };
}

const TUTORIAL_STEPS: TutorialStep[] = [
  {
    title: '1. Criar tarefas e compromissos',
    summary:
      'Você pode anotar pelo painel ou conversando em linguagem natural (no chat aqui ou no Telegram).',
    bullets: [
      'Tarefas da casa (dos dois): comece com "Nova tarefa: lavar a louça amanhã às 20h" ou use o botão Nova tarefa.',
      'Agenda pessoal (só você vê): comece com "Me lembra de ir ao dentista quinta às 15h" ou crie em Agenda.',
      'Na conversa, nada é gravado sem sua confirmação no cartão de revisão.',
    ],
    cta: { label: 'Criar primeira tarefa', to: '/tarefas/nova' },
  },
  {
    title: '2. Consultar o que falta',
    summary: 'Tudo fica organizado por visão para você achar rápido o que importa hoje.',
    bullets: [
      'No Resumo você vê atrasadas, vencendo na semana e o balanço recente.',
      'Em Tarefas dá para buscar, filtrar por pessoa, cômodo ou categoria, e ver tudo no Calendário.',
      'No chat ou Telegram, pergunte "O que falta fazer?", "/hoje" ou "/agenda".',
    ],
    cta: { label: 'Abrir lista de tarefas', to: '/tarefas' },
  },
  {
    title: '3. Concluir e desfazer sem medo',
    summary: 'Errou ou concluiu sem querer? Dá para voltar atrás em um clique.',
    bullets: [
      'Conclua direto na lista, nos detalhes, respondendo "Feito 1" no chat ou tocando no botão do lembrete.',
      'Depois de qualquer ação, o aviso mostra "Desfazer" (ou diga "desfazer" na conversa em até 15 minutos).',
      'Quer praticar com tarefas de teste? Faça o treino rápido de 2 minutos na conversa.',
    ],
    cta: { label: 'Fazer treino na conversa', to: '/conversar?enviar=treino' },
  },
];

function OnboardingTutorialDialog({ auto, onClose }: { auto: boolean; onClose: () => void }) {
  const { api, me, intensity, refresh } = useApp();
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const current = TUTORIAL_STEPS[step] ?? TUTORIAL_STEPS[0];
  if (!current) return null;
  const last = step === TUTORIAL_STEPS.length - 1;
  const shouldPersistFinish = auto || me.member.tutorial_step === 0;

  async function finishAndClose() {
    if (busy) return;
    if (!shouldPersistFinish) {
      onClose();
      return;
    }
    setBusy(true);
    try {
      await api.updateTraining({ action: 'finish' });
      refresh();
    } catch {
      // Mesmo sem resposta do servidor, fecha o modal para não travar a pessoa.
    } finally {
      setBusy(false);
      onClose();
    }
  }

  return (
    <Modal label="Tutorial de primeiros passos" onClose={() => void finishAndClose()}>
      <div className="tutorial-modal">
        <div className="tutorial-head">
          {intensity !== 'off' && <Mascot size={56} framed />}
          <div>
            <p className="tutorial-kicker">
              Passo {step + 1} de {TUTORIAL_STEPS.length}
            </p>
            <h2>
              {intensity === 'off'
                ? `Boas-vindas, ${me.member.display_name}`
                : `Boas-vindas, camarada ${me.member.display_name}!`}
            </h2>
          </div>
        </div>

        <div className="tutorial-dots" aria-hidden="true">
          {TUTORIAL_STEPS.map((item, i) => (
            <span
              key={item.title}
              className={`tutorial-dot${i === step ? ' is-active' : i < step ? ' is-done' : ''}`}
            />
          ))}
        </div>

        <section className="tutorial-body" aria-live="polite">
          <h3>{current.title}</h3>
          <p>{current.summary}</p>
          <ul>
            {current.bullets.map((bullet) => (
              <li key={bullet}>{bullet}</li>
            ))}
          </ul>
          {current.cta && (
            <p>
              <Link
                to={current.cta.to}
                className="btn"
                onClick={() => {
                  void finishAndClose();
                }}
              >
                {current.cta.label}
              </Link>
            </p>
          )}
        </section>

        <div className="tutorial-footer">
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy}
            onClick={() => void finishAndClose()}
          >
            Pular tutorial
          </button>
          <div className="actions">
            {step > 0 && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => setStep((s) => Math.max(0, s - 1))}
              >
                Anterior
              </button>
            )}
            {last ? (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void finishAndClose()}
              >
                Concluir tutorial
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => setStep((s) => Math.min(TUTORIAL_STEPS.length - 1, s + 1))}
              >
                Próximo
              </button>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}

/**
 * Modal de boas-vindas e tutorial integrado (criar, consultar, concluir). Abre automaticamente
 * quando `tutorial_step === 0` no shell ou sob demanda na página de Primeiros passos.
 */
export function OnboardingTutorialModal({
  open,
  auto = false,
  onClose,
}: {
  open: boolean;
  auto?: boolean;
  onClose: () => void;
}) {
  if (!open) return null;
  return <OnboardingTutorialDialog auto={auto} onClose={onClose} />;
}

/** Exemplos prontos e atalhos para o treino guiado (que acontece na conversa). */
export function GetStartedPage() {
  const { me, text } = useApp();
  const [tutorialOpen, setTutorialOpen] = useState(false);
  const step = me.member.tutorial_step;
  return (
    <section aria-labelledby="start-title">
      <h1 id="start-title">{text.startTitle}</h1>
      <p className="muted">{text.startIntro}</p>

      <div className="card">
        <h2>Como funciona em 3 passos</h2>
        <ol>
          <li>
            <strong>Escolha escrevendo normalmente:</strong> comece com <q>Me lembra de…</q> para
            sua <strong>Agenda pessoal</strong> (só você vê) ou <q>Nova tarefa:…</q> para{' '}
            <strong>Tarefas da casa</strong> (dos dois).
          </li>
          <li>
            <strong>Revise antes de salvar:</strong> se faltar dia ou horário, o bot pergunta e
            mostra um cartão de revisão — nada é gravado até você responder <q>sim</q>.
          </li>
          <li>
            <strong>Receba lembretes no Telegram:</strong> os avisos chegam na hora (e antes, se
            quiser) com botões prontos para concluir ou adiar.
          </li>
        </ol>
        <div className="actions">
          <button type="button" className="btn btn-primary" onClick={() => setTutorialOpen(true)}>
            Ver tutorial guiado
          </button>
        </div>
      </div>

      <div className="card">
        <h2>Treino rápido (2 minutos)</h2>
        <p>
          Cinco passos guiados na conversa para testar sem medo: criar, consultar, concluir e ver o
          resumo. As tarefas de treino não entram nas suas listas reais e são apagadas no final.
        </p>
        {step !== null && step >= 1 && (
          <p className="muted">
            Treino na conversa {me.member.tutorial_paused ? 'pausado' : 'em andamento'} (passo{' '}
            {step} de 5).
          </p>
        )}
        <div className="actions">
          <Link to="/conversar?enviar=treino" className="btn btn-primary">
            Começar o treino
          </Link>
          <Link to="/conversar?enviar=reiniciar%20treino" className="btn">
            Reiniciar o treino
          </Link>
        </div>
      </div>

      <OnboardingTutorialModal open={tutorialOpen} onClose={() => setTutorialOpen(false)} />

      {TOPICS.map((topic) => {
        const TopicIcon = topic.icon;
        return (
          <div key={topic.title} className="card">
            <h2 className="card-heading">
              <span
                className={`topic-icon${topic.tone === 'agenda' ? ' topic-icon-agenda' : ''}`}
                aria-hidden="true"
              >
                <TopicIcon size={18} />
              </span>
              {topic.title}
            </h2>
            {topic.hint && <p className="muted">{topic.hint}</p>}
            <ul className="examples">
              {topic.examples.map((example) => (
                <li key={example}>
                  <q>{example}</q>
                  <CopyButton value={example} />
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}
