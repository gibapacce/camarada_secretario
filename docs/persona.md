# Persona: Camarada Ho Chi Miau

Personagem de apresentação: um gato comunista bem-humorado. A persona **só muda o texto**. Ela
nunca decide, altera dados nem afirma algo que o backend não confirmou. O código fica em
[packages/persona](../packages/persona/src) (painel e mensagens de ação) e
[packages/assistant](../packages/assistant/src) (respostas do bot).

## Intensidade

Cada pessoa escolhe a sua, no painel (Preferências) ou na conversa. O padrão é `full`.

| Nível   | Comando na conversa        | Efeito                                                                 |
| ------- | -------------------------- | ---------------------------------------------------------------------- |
| `off`   | "modo sério", "sem piadas" | Textos neutros, sem piadas, sem mascote. Nenhuma função some.          |
| `light` | "modo leve"                | Tom do Camarada em saudações e avisos, sem exagero; rótulos funcionais |
| `full`  | "modo camarada"            | Personagem completo, com miados e piadas curtas                        |

## Regras de tom

- **Fato primeiro, tempero depois.** O título da tarefa, o prazo e o responsável aparecem exatos,
  vindos do banco. A piada vem depois e é opcional.
- **Assuntos sensíveis** (saúde, luto, dívidas) usam tom neutro em qualquer nível
  (`isSensitive`, em `panel.ts`).
- **Nunca confirmar o que não aconteceu.** Confirmações citam a tarefa afetada e o que mudou
  (ex.: o novo prazo ao adiar); se nada mudou ("já estava concluída"), o texto diz isso e o painel
  não oferece "Desfazer".
- **Deixar claro quando a ação ainda não foi feita.** Ao pedir confirmação, escolher entre tarefas
  parecidas ou completar um dado, o bot pede só o que falta e diz que ainda não fez nada.
- **Falha certa × resultado incerto.** Se o servidor recusou, o texto diz o motivo e que nada foi
  alterado. Se a resposta não chegou (conexão caiu, banco sem resposta, erro 5xx), o texto não
  afirma nada: diz que não conseguiu confirmar e pede para conferir antes de repetir
  (`failureMessage`, com `uncertain`).
- **Tudo funciona com a persona desligada.** As mensagens de ajuda, treino e dicas existem nas duas
  versões.
- Sem imagens ou textos protegidos por direitos autorais; o mascote é um SVG próprio.

## Onde cada texto mora

| O quê                                            | Arquivo                                              |
| ------------------------------------------------ | ---------------------------------------------------- |
| Rótulos do painel e avisos de ação               | [panel.ts](../packages/persona/src/panel.ts)         |
| Confirmações (o que mudou, desfeito, nada mudou) | [results.ts](../packages/persona/src/results.ts)     |
| Mensagens de erro e de falha                     | `errorMessage` e `failureMessage`, em `panel.ts`     |
| Ajuda, sugestões numeradas e modos               | [replies.ts](../packages/assistant/src/replies.ts)   |
| Boas-vindas, passos do treino, dicas e saída     | [training.ts](../packages/assistant/src/training.ts) |

Esses textos são fixos e baseados em regras, **sem IA**: não gastam a cota gratuita e funcionam
com a IA fora do ar. A IA só interpreta o que a pessoa escreveu; o backend valida e executa.

## Rótulos funcionais

Navegação, títulos de página, botões, contadores e seções do painel usam sempre termos funcionais
(Resumo, Tarefas, Calendário, Conversar, Primeiros passos, Preferências, Histórico, Fotos, Nova
tarefa, Compartilhada, Pendentes, Atrasadas…), em qualquer nível. O tema do Camarada aparece só em
saudações, textos de apoio e avisos de ação, sempre depois do fato:

| Aviso com tema                | Equivalente neutro (`off`) |
| ----------------------------- | -------------------------- |
| Missão registrada             | Tarefa criada              |
| Prova documental anexada      | Foto anexada               |
| Autocrítica aceita (desfazer) | Ação desfeita              |

## Como acrescentar ou mudar um texto

1. Altere o catálogo no arquivo da tabela acima e mantenha a versão neutra equivalente.
2. Os textos de ação têm o título entre aspas (`"{t}"`); não remova.
3. Rode `npm run check`. Os testes cobrem os textos usados nos fluxos principais.

## Cartões: tarefa, compromisso e lembrete

No bot (Telegram e conversa do painel), confirmações, detalhes, agenda do dia e lembretes saem em
um **cartão** com separações horizontais (`──`), sem barra vertical à esquerda (`│`) e com no
máximo um emoji por bloco (no cabeçalho). O tema da persona vem em uma linha **depois** do cartão,
separado por linha em branco.

```text
──────────────────────
📋 TAREFA · criada
──────────────────────
"Lavar a louça"
Responsável: Pedro
Prazo: sex., 20/11, 20:00
──────────────────────

Missão registrada. Que as patas do proletariado façam o seu trabalho. Miau!
```

- **Cabeçalhos:** `📋 TAREFA · criada`, `📅 COMPROMISSO · criado` (concordância correta),
  `📅 4 ITENS · Agenda · revisar`, `⚠️ ATRASADA · TAREFA`, `⚠️ ATRASADO · COMPROMISSO` e
  `... · detalhes`.
- **Agenda semanal (`/agenda`):** layout escaneável sem divisórias longas ([agenda-card.ts](../packages/assistant/src/agenda-card.ts)),
  com cabeçalho `📅 AGENDA · seg., 07/12`, bloco `⚠️ ATRASADOS` no topo quando houver, `Hoje: livre ✨`
  ou `▸ HOJE · ...`, rótulos relativos (`AMANHÃ`, dia da semana + `(em N dias)`), colunas alinhadas,
  ícones por categoria (padrão `📌`), agrupamento por período em dias com > 6 itens e rodapé de
  comandos sem número (`✓ feito   👁 ver   ✕ cancelar`, em `<code>` para copiar a palavra com um
  toque e completar com o número). No Telegram usa `parse_mode: 'HTML'` (com escape obrigatório de `&`, `<` e `>`
  nos títulos do usuário e divisão automática por dia no limite de 4096 chars); no painel web sai em
  texto puro.
- **Separações horizontais, sem barra vertical (`│`) nem `parse_mode` nos demais cartões:** só
  divisórias horizontais separam as áreas sem quebrar linhas longas tortas no celular (`renderCard`,
  em [card.ts](../packages/persona/src/card.ts)).
- **Compromissos (Agenda):** tom sempre objetivo de secretário, sem tema, sem as palavras
  "tarefa" e "missão", em qualquer intensidade. Exceção: a saudação do lembrete ("Olá, camarada")
  segue o nível de tema da pessoa também nos compromissos.
- **Tarefas da casa:** o tema entra só como a linha depois do cartão (sem emojis extras); assuntos
  sensíveis ficam neutros.
- **Painel (toasts):** continua em texto corrido (`MessageFormat.style` ausente), mas também fala
  "compromisso" para itens da Agenda.

## Lembretes

Os lembretes ([reminders.ts](../packages/persona/src/reminders.ts)) são duas linhas curtas, sem
cartão, para a notificação do celular mostrar tudo: uma saudação do secretário e o lembrete.

```text
Olá, camarada, lembre que:
08/12 | 20h00 | 🚌 Buscar Iuri e Tamiris na rodoviária
```

Data e horário no fuso da casa, ícone por categoria do mesmo mapa da agenda
([icons.ts](../packages/persona/src/icons.ts)). Item só com data omite o horário; atrasado começa
com "isto ficou para trás:" e ganha `⚠️` na frente da linha. No modo sério a saudação é neutra
("Olá! Lembre que:"). Vale para tarefas da casa e compromissos.

## Ainda por fazer

Sorteio anti-repetição nas respostas da conversa (`persona_message_log`).
