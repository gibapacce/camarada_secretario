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

/** Exemplos prontos e atalhos para o treino guiado (que acontece na conversa). */
export function GetStartedPage() {
  const { text } = useApp();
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
      </div>

      <div className="card">
        <h2>Treino rápido (2 minutos)</h2>
        <p>
          Cinco passos guiados na conversa para testar sem medo: criar, consultar, concluir e ver o
          resumo. As tarefas de treino não entram nas suas listas reais e são apagadas no final.
        </p>
        <div className="actions">
          <Link to="/conversar?enviar=treino" className="btn btn-primary">
            Começar o treino
          </Link>
          <Link to="/conversar?enviar=reiniciar%20treino" className="btn">
            Reiniciar o treino
          </Link>
        </div>
      </div>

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
