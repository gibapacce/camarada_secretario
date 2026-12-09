# Concluídos

Registro do que já foi entregue, do mais novo para o mais antigo. O que ainda falta fazer fica no
[BACKLOG.md](../BACKLOG.md).

**Regra:** ao concluir um item do backlog, mova-o para cá **na mesma PR**, no topo, com data,
branch (ou PR) e uma ou duas linhas do que mudou, mais links. O detalhe longo mora em
[architecture.md](architecture.md), [persona.md](persona.md) e [telegram.md](telegram.md), não aqui.

## 09/12/2026 — Manter a conversa ao trocar de aba no painel

[ChatPage.tsx](../apps/web/src/pages/ChatPage.tsx) passou a persistir as mensagens da conversa
(até 100 itens, incluindo botões de ação e reenvio) e o rascunho do campo de texto em
`sessionStorage` isolado por `member.id`, com botão **Limpar conversa** e limpeza automática ao sair
em [App.tsx](../apps/web/src/App.tsx). Fluxo de troca de aba coberto em
[main-flows.spec.ts](../tests/e2e/main-flows.spec.ts). Branch `feat/persist-chat-session`.
([ChatPage.tsx](../apps/web/src/pages/ChatPage.tsx), [App.tsx](../apps/web/src/App.tsx),
[main-flows.spec.ts](../tests/e2e/main-flows.spec.ts))

## 09/12/2026 — Modo escuro no painel com botão animado sol/lua (`prefers-color-scheme`)

Adicionado tema escuro automático via `@media (prefers-color-scheme: dark)` e `data-theme` em
[styles.css](../apps/web/src/styles.css), `<meta name="theme-color">` adaptativo em
[index.html](../apps/web/index.html), o botão animado sol/lua [ThemeToggle.tsx](../apps/web/src/components/ThemeToggle.tsx)
no topo (persistido em `localStorage`) e testes WCAG 2.1 AA em claro e escuro em
[a11y.spec.ts](../tests/e2e/a11y.spec.ts). Branch `feat/dark-mode`.
([ThemeToggle.tsx](../apps/web/src/components/ThemeToggle.tsx),
[styles.css](../apps/web/src/styles.css), [index.html](../apps/web/index.html),
[a11y.spec.ts](../tests/e2e/a11y.spec.ts))

## 09/12/2026 — Criar tarefa recorrente pela conversa

Adicionado `parseRecurrence` em [dates.ts](../packages/assistant/src/dates.ts) e suporte a
`recurrence` em [intents.ts](../packages/assistant/src/intents.ts),
[rules.ts](../packages/assistant/src/rules.ts), [replies.ts](../packages/assistant/src/replies.ts) e
[engine.ts](../packages/assistant/src/engine.ts). Mensagens como `"toda segunda lavar o banheiro às 9h"`,
`"todo dia 5 pagar a internet"`, `"toda segunda e quinta"` e `"a cada 2 semanas na sexta"` abrem o
rascunho com a linha `Repetição:` no cartão de revisão e gravam a série recorrente via `createTask`
ao confirmar. Branch `feat/recurrence-conversation`.
([dates.ts](../packages/assistant/src/dates.ts), [rules.ts](../packages/assistant/src/rules.ts),
[engine.ts](../packages/assistant/src/engine.ts), [replies.ts](../packages/assistant/src/replies.ts))

## 09/12/2026 — Vocabulário pt-BR expandido e fuzzy matching de datas (`TEST-03`)

Criado [packages/assistant/src/vocabulary.ts](../packages/assistant/src/vocabulary.ts) com
Levenshtein limitado e tabelas declarativas de sinônimos pt-BR coloquiais (confirmação, desfazer,
consultas, criação, conclusão com proteção contra negações como `"não fiz..."` e adiamento).
[dates.ts](../packages/assistant/src/dates.ts) passou a aceitar abreviações (`hj`, `fds`, `na seg`,
`daqui a N dias`, `semana que vem`, `meia-noite`) e erros de digitação (`amanh`, `segnda`, `sbaado`,
`hojr`) com lista de stopwords domésticas (`quarto`, `sabão`, `porta`, `terra`, `seguro`) para
evitar falsos positivos. Branch `feat/ptbr-vocabulary-fuzzy-parser`.
([vocabulary.ts](../packages/assistant/src/vocabulary.ts),
[dates.ts](../packages/assistant/src/dates.ts), [rules.ts](../packages/assistant/src/rules.ts))

## 09/12/2026 — Testes de acessibilidade WCAG 2.1 AA na CI (`TEST-04`)

Instalado `@axe-core/playwright`, extraído o helper [mock-backend.ts](../tests/e2e/mock-backend.ts)
e criada a suíte [tests/e2e/a11y.spec.ts](../tests/e2e/a11y.spec.ts) executada automaticamente no
job `E2E (Playwright)` da CI. Valida WCAG 2.0/2.1 A e AA (contraste, ARIA, rótulos e semântica) em
Login, Resumo, Tarefas, Nova tarefa, Conversar, Preferências e Primeiros passos, além da navegação
por teclado via link "Pular para o conteúdo". Branch `test/a11y-wcag-aa`.
([a11y.spec.ts](../tests/e2e/a11y.spec.ts), [mock-backend.ts](../tests/e2e/mock-backend.ts))

## 09/12/2026 — Fluxos principais cobertos com teste de navegador (Playwright) na CI

Adicionado `@playwright/test`, [playwright.config.ts](../playwright.config.ts) e a suíte
[tests/e2e/main-flows.spec.ts](../tests/e2e/main-flows.spec.ts) (`npm run test:e2e`) cobrindo em
Chromium real os fluxos de login → criação → conclusão → desfazer, conversa com rascunho e
confirmação por botão, e resposta perdida → reenvio reutilizando a mesma `Idempotency-Key`.
Incluído o job `E2E (Playwright)` em [.github/workflows/ci.yml](../.github/workflows/ci.yml).
Branch `test/e2e-browser-flows`.
([playwright.config.ts](../playwright.config.ts), [main-flows.spec.ts](../tests/e2e/main-flows.spec.ts),
[ci.yml](../.github/workflows/ci.yml))

## 09/12/2026 — CI com migrations em PGlite

Adicionada a suíte dedicada [migrations.test.ts](../packages/db/src/migrations.test.ts) (script
`npm run test:migrations`) validando nomenclatura e ordem das migrations, aplicação sequencial em
PGlite limpo, presença de todas as RPCs de `DB_FUNCTIONS`, RLS ligado em todas as tabelas públicas,
revogação de `EXECUTE` de `PUBLIC` e idempotência do `seed.sql`. Incluído o job dedicado
`Migrations (PGlite)` em [.github/workflows/ci.yml](../.github/workflows/ci.yml). Branch
`test/ci-pglite-migrations`.
([ci.yml](../.github/workflows/ci.yml), [migrations.test.ts](../packages/db/src/migrations.test.ts))

## 09/12/2026 — Cobertura de código com Vitest v8 (`TEST-05`)

Instalado `@vitest/coverage-v8`, adicionados os scripts `test:coverage` na raiz e em todos os
workspaces, e configurados [vitest.config.ts](../vitest.config.ts),
[packages/db/vitest.config.ts](../packages/db/vitest.config.ts) (90,96% linhas / 89,56% statements)
e [packages/assistant/vitest.config.ts](../packages/assistant/vitest.config.ts) (91,01% linhas /
88,41% statements) com meta mínima de 80% em linhas, statements e funções. Branch
`test/code-coverage`.
([vitest.config.ts](../vitest.config.ts), [db](../packages/db/vitest.config.ts),
[assistant](../packages/assistant/vitest.config.ts))

## 09/12/2026 — Limpeza diária de fotos órfãs e dados transitórios vencidos

Adicionada a migração `20261209100000_cleanup_orphans_and_transient.sql` com `storage_cleaned_at` em
`task_photos` e as funções em lotes `cleanup_transient_data` (estado da conversa e códigos Telegram
vencidos, e `processed_messages` após 30 dias), `list_orphan_photos` (fotos removidas logicamente há
mais de 7 dias e objetos órfãos em `storage.objects` após 24 h) e `mark_photos_cleaned`.
`runDailyCleanup` ([reminders.ts](../apps/worker/src/reminders.ts)) e o Cron diário
([index.ts](../apps/worker/src/index.ts)) passam a executar a limpeza em lotes (com suporte a modo
simulação via `CLEANUP_DRY_RUN = "true"`, ativo em produção com `"false"` em
[wrangler.jsonc](../apps/worker/wrangler.jsonc)). Branch `feat/daily-cleanup-orphans`. **Aplique a
migração `20261209100000_cleanup_orphans_and_transient.sql` no Supabase antes do deploy do Worker.**
([migration](../supabase/migrations/20261209100000_cleanup_orphans_and_transient.sql),
[db](../packages/db/src/reminders.ts), [Worker](../apps/worker/src/reminders.ts),
[wrangler.jsonc](../apps/worker/wrangler.jsonc))

## 09/12/2026 — Tipos compartilhados entre Worker e Painel (`ARQ-04`)

Criado [packages/shared/src/api.ts](../packages/shared/src/api.ts) com os contratos Request/Response
da API HTTP (exportados por `@camarada/shared/api`). O Worker
([api.ts](../apps/worker/src/api.ts)) passou a tipar `json<T>()` e os payloads recebidos com esses
tipos, e o painel ([api.ts](../apps/web/src/lib/api.ts)) removeu as definições duplicadas passando a
importá-las de `@camarada/shared/api`. Branch `chore/shared-api-types`.
([shared/api.ts](../packages/shared/src/api.ts), [Worker](../apps/worker/src/api.ts),
[Web](../apps/web/src/lib/api.ts))

## 08/12/2026 — Tela de "Primeiros passos" com tutorial integrado (`UX-02`)

Adicionada a rota `POST /api/me/training` no Worker (`apps/worker/src/api.ts`) reutilizando
`update_member_training`, e o modal `OnboardingTutorialModal` em
[GetStartedPage.tsx](../apps/web/src/pages/GetStartedPage.tsx) conectado ao shell
([App.tsx](../apps/web/src/App.tsx)). Quando `tutorial_step === 0`, o modal abre automaticamente
guiando em 3 passos (criar, consultar, concluir/desfazer) com botão **Pular tutorial**; na tela de
Primeiros passos também pode ser reaberto sob demanda via **Ver tutorial guiado**. Branch
`feat/onboarding-tutorial-modal`.
([API](../apps/worker/src/api.ts), [GetStartedPage](../apps/web/src/pages/GetStartedPage.tsx),
[App](../apps/web/src/App.tsx))

## 08/12/2026 — Configurar e editar séries recorrentes no painel

`get_task` passou a devolver a regra de recorrência (`recurrence`) e `update_task` passou a aceitar
criação/edição/encerramento de recorrência com escopo (`this` para só esta ocorrência, `following`
para esta e as próximas), com reversão completa em `_undo_event` (`20261208170000_recurrence_editing.sql`).
Os detalhes da tarefa exibem a regra formatada e [TaskForm.tsx](../apps/web/src/components/TaskForm.tsx)
permite escolher o intervalo (1–12), alternar o alcance da edição e encerrar ou configurar séries.
Branch `feat/recurrence-panel`. **Aplique a migração `20261208170000_recurrence_editing.sql` no Supabase
antes do deploy do Worker.**
([migration](../supabase/migrations/20261208170000_recurrence_editing.sql),
[db](../packages/db/src/tasks.ts), [API](../apps/worker/src/api.ts),
[TaskForm](../apps/web/src/components/TaskForm.tsx),
[TaskDetailsPage](../apps/web/src/pages/TaskDetailsPage.tsx))

## 08/12/2026 — Agenda pessoal do dia enviada de manhã cedo pelo Telegram

Adicionadas preferências individuais (`daily_agenda_enabled/time`, padrão `07:00`) e tipo `agenda`
em `summary_deliveries` (`20261208160000_daily_agenda.sql`), filtrando apenas compromissos pessoais
(`module = 'personal'`) do próprio membro e respeitando fuso e silêncio da casa. `agendaDayHtmlMessages`
([agenda-card.ts](../packages/assistant/src/agenda-card.ts)) formata o cartão em HTML escapado para
`runSummaries` ([reminders.ts](../apps/worker/src/reminders.ts)) com botão **Abrir agenda**; a adesão
e o horário podem ser configurados em [PreferencesPage.tsx](../apps/web/src/pages/PreferencesPage.tsx)
ou pelo bot (_"ativar agenda diária às 7h"_). Branch `feat/agenda-diaria-telegram`.
([migration](../supabase/migrations/20261208160000_daily_agenda.sql),
[agenda-card](../packages/assistant/src/agenda-card.ts),
[Worker](../apps/worker/src/reminders.ts),
[Preferências](../apps/web/src/pages/PreferencesPage.tsx))

## 08/12/2026 — Envio automático dos resumos diário e semanal pelo Telegram

Adicionadas preferências individuais de resumo diário e semanal (`daily_summary_enabled/time`,
`weekly_summary_enabled/day/time`) e fila deduplicada `summary_deliveries`
(`20261208150000_scheduled_summaries.sql`) respeitando fuso horário e silêncio da casa. O Cron `*/5`
passou a rodar `runSummaries` (e o diário limpa entregas antigas via `cleanup_summaries`), o bot
aceita comandos de adesão/horário (`set_summary`) e o painel ganhou a seção **Resumos automáticos
no Telegram** em [PreferencesPage.tsx](../apps/web/src/pages/PreferencesPage.tsx). Branch
`feat/resumos-automaticos-telegram`.
([migration](../supabase/migrations/20261208150000_scheduled_summaries.sql),
[db](../packages/db/src/reminders.ts), [persona](../packages/persona/src/reminders.ts),
[assistente](../packages/assistant/src/rules.ts), [Worker](../apps/worker/src/reminders.ts),
[Preferências](../apps/web/src/pages/PreferencesPage.tsx))

## 08/12/2026 — Busca sem acentos, filtros, ordenação e paginação em `/api/tasks` e na lista de tarefas (`PERF-02`)

Atualizada a função SQL `list_tasks` (`20261208140000_list_tasks_search_pagination.sql`) com helper
`_fold_text` para busca sem acentos em título/descrição/cômodo/categoria, filtros por cômodo e categoria,
ordenação (`due`, `priority`, `recent`), limite padrão 100, `offset` e indicador `has_more`. A rota
`GET /api/tasks` e a página [TasksPage.tsx](../apps/web/src/pages/TasksPage.tsx) passaram a expor busca,
filtros, ordenação e botão **Carregar mais** sincronizados na URL. Branch
`feat/busca-filtros-paginacao-tarefas`.
([migration](../supabase/migrations/20261208140000_list_tasks_search_pagination.sql),
[db](../packages/db/src/tasks.ts), [API](../apps/worker/src/api.ts),
[Tarefas](../apps/web/src/pages/TasksPage.tsx))

## 08/12/2026 — Medição e orçamento de CPU do Worker (`PERF-01`)

Adicionada a suíte `apps/worker/src/cpu-budget.test.ts` medindo p50/p95 em 100 iterações dos caminhos
quentes do Worker (`parseRules` incluindo entradas de ~1000 chars, validação Zod e verificação JWT ES256

- `handleApi`), validando **p95 < 7 ms** (medição atual < 1 ms, bem abaixo do limite de 10 ms do plano
  Free) e documentado o acompanhamento de CPU Time no painel da Cloudflare em `docs/operacao.md`. Branch
  `perf/medir-cpu-worker`.
  ([teste](../apps/worker/src/cpu-budget.test.ts), [operação](operacao.md))

## 08/12/2026 — Reenvio idempotente no painel ao perder resposta

Quando uma ação em `runAction` (`App.tsx`) ou uma mensagem no chat (`ChatPage.tsx`) falha sem resposta
conclusiva (`outcomeUnknown`), o painel agora mantém o aviso visível com o botão **Reenviar**, que repete
a requisição com a mesma `Idempotency-Key` original — evitando duplicação se o servidor já tiver gravado
a alteração. Branch `feat/reenvio-idempotente-painel`.
([App](../apps/web/src/App.tsx), [Chat](../apps/web/src/pages/ChatPage.tsx),
[testes](../apps/web/src/App.test.tsx))

## 08/12/2026 — Fila de lembretes respeita tentativa atual e `retry_after` do Telegram

`finish_reminder` (`20261208130000_reminder_attempt_and_retry_after.sql`) passa a validar `p_attempt`
contra `attempt_count` (uma reserva expirada não sobrescreve a tentativa mais recente) e a aceitar
`p_retry_after_seconds`, usando `greatest(backoff, retry_after)` em respostas 429. `createTelegramClient`
lê `parameters.retry_after` (ou cabeçalho `Retry-After`) em 429 e `runReminders` envia ambos ao banco.
Branch `fix/lembretes-tentativa-e-retry-after`.
([migration](../supabase/migrations/20261208130000_reminder_attempt_and_retry_after.sql),
[db](../packages/db/src/reminders.ts), [Telegram](../apps/worker/src/telegram.ts),
[lembretes](../apps/worker/src/reminders.ts))

## 08/12/2026 — Testes end-to-end de isolamento da Agenda na API (`TEST-01`)

Adicionada a suíte `apps/worker/src/api-modules.test.ts` validando de ponta a ponta (HTTP + JWT + Worker

- PGlite + Storage + Assistente) que compromissos pessoais (`module = 'personal'`) de um membro não vazam
  nem podem ser alterados por outro membro da mesma casa ou vizinho em `GET/POST /api/tasks`, `GET/PATCH
/api/tasks/:id`, `complete/reopen/cancel`, upload/remoção de fotos (sem deixar arquivo órfão),
  `GET /api/summary`, `POST /api/assistant` e `POST /api/undo`. Branch `test/isolamento-agenda-api`.
  ([testes](../apps/worker/src/api-modules.test.ts), [API](../apps/worker/src/api.ts))

## 08/12/2026 — Monitor de saúde em `/api/health` e alertas operacionais ao dono via Telegram

Expandida a rota `/api/health` para consultar `system_health` no banco (retornando métricas agregadas dos
lembretes sem dados pessoais, status `ok`/`degraded` e `503` se o banco falhar) e adicionada a tabela
`system_alerts` com `claim_health_alerts` e `cleanup_health_alerts` (`20261208120000_health_monitoring.sql`).
O Cron `*/5` passa a avisar o dono da casa pelo Telegram (respeitando silêncio e deduplicado por dia) em
caso de falhas repetidas de lembretes, 24 h sem lembretes com tarefas vencidas, ou casa sem atividade por
mais de 24 h. Branch `feat/monitor-saude-e-alertas`.
([migration](../supabase/migrations/20261208120000_health_monitoring.sql),
[lembretes db](../packages/db/src/reminders.ts), [persona](../packages/persona/src/reminders.ts),
[API](../apps/worker/src/api.ts), [Cron](../apps/worker/src/reminders.ts))

## 08/12/2026 — Ajustes da casa no painel (horário de silêncio e lembrete de atrasadas)

Criada a função SQL `update_household_settings` (`20261208110000_household_settings.sql`), o serviço
em `@camarada/db`, a rota `PATCH /api/households/settings` no Worker e a seção "Ajustes da casa" em
Preferências, permitindo ativar/desativar e ajustar `quiet_start`/`quiet_end`, além do horário e
limite de dias do lembrete diário de atrasadas, sem precisar editar via SQL. Branch
`feat/ajustes-da-casa`.
([migration](../supabase/migrations/20261208110000_household_settings.sql),
[membros](../packages/db/src/members.ts), [API](../apps/worker/src/api.ts),
[Preferências](../apps/web/src/pages/PreferencesPage.tsx))

## 08/12/2026 — Botões "Desfazer" direcionados à ação original

`undo_last_action` passa a aceitar alvo explícito (`p_task_id`, `p_batch_id` e
`p_expected_updated_at` em `20261208100000_targeted_undo.sql`). O toast do painel e o botão
`↩️ Desfazer` do assistente/Telegram guardam o alvo da ação exibida: se outra tarefa B for alterada
depois, clicar em "Desfazer" no aviso de A reverte só A (nunca B), e se A tiver sido alterada depois
explica o conflito (`undo_conflict`). O comando de texto "desfazer" segue revertendo a última ação.
Branch `fix/desfazer-acao-especifica`.
([migration](../supabase/migrations/20261208100000_targeted_undo.sql),
[db](../packages/db/src/tasks.ts), [assistente](../packages/assistant/src/engine.ts),
[API](../apps/worker/src/api.ts), [painel](../apps/web/src/App.tsx))

## 08/12/2026 — Backup restaurável com ordem de eventos, detecção de cópia parcial e teste em PGlite

`scripts/backup.mjs` passa a exportar `task_events` ordenado por `seq`, grava `manifest.json` com
exclusões intencionais e status `complete`, e retorna código de saída `1` quando alguma foto falha
ao baixar. `docs/operacao.md` documenta a restauração com `OVERRIDING SYSTEM VALUE` e `setval` para
`task_events.seq`, validada em banco limpo PGlite (recorrências, histórico, undo e fotos). Branch
`fix/backup-restauravel`.
([backup](../scripts/backup.mjs), [teste](../packages/db/src/backup-restore.test.ts),
[operação](operacao.md))

## 07/12/2026 — Lembrete do Telegram curto, com saudação do secretário

O lembrete deixa de ser um cartão e vira duas linhas legíveis na notificação: a saudação ("Olá,
camarada, lembre que:"; no modo sério, "Olá! Lembre que:") e
`08/12 | 20h00 | 🚌 Buscar Iuri e Tamiris na rodoviária`. Item só com data omite o horário e
atrasado diz "isto ficou para trás:" com `⚠️` na frente; os botões (Concluir, Adiar 1 h, Amanhã,
abrir) continuam. O mapa de ícones da agenda passou para `@camarada/persona` e é compartilhado.
Branch `feat/lembrete-uma-linha`.
([lembrete](../packages/persona/src/reminders.ts), [ícones](../packages/persona/src/icons.ts),
[envio](../apps/worker/src/reminders.ts))

## 07/12/2026 — Rodapé da agenda sem número e "feito", "ver" e "cancelar" sem número

O rodapé do card de `/agenda` passa a `✓ feito   👁 ver   ✕ cancelar` (em `<code>` no Telegram):
tocar copia só a palavra, e a pessoa completa com o número. Sozinhos, "feito", "ver" e "cancelar"
não executam nada: o bot pergunta "Qual item?" com o intervalo válido e botões numerados (até 20) e
guarda a ação por 2 minutos; número válido executa, inexistente repete o intervalo, outro texto
descarta. Também aceita "feito3", "/feito 3", "/ver 3" e maiúsculas. Branch
`feat/comandos-sem-numero`.
([rodapé](../packages/assistant/src/agenda-card.ts), [regras](../packages/assistant/src/rules.ts),
[motor](../packages/assistant/src/engine.ts), [Telegram](../apps/worker/src/telegram.ts))

## 07/12/2026 — Card escaneável de `/agenda` com HTML escapado no Telegram

Refatora `/agenda` em funções pequenas e testáveis (`formatar_cabecalho`, `formatar_dia`,
`formatar_item`, `escolher_icone`, `formatar_rodape`, `dividir_mensagens`) com rótulos relativos
(`HOJE`, `AMANHÃ`, dia em maiúsculas + `(em N dias)`), bloco `⚠️ ATRASADOS` no topo, colunas
alinhadas (padding para 10+ itens), ícones por mapa configurável (padrão `📌`), agrupamento por
período em dias com > 6 itens e rodapé de comandos em uma linha. No Telegram usa `parse_mode: 'HTML'`
com escape de `&`, `<` e `>` nos títulos do usuário, `<code>` tocável nos comandos e divisão por dia
no limite de 4096 caracteres. Branch `feat/agenda-card-escaneavel`.
([formatador](../packages/assistant/src/agenda-card.ts),
[respostas](../packages/assistant/src/replies.ts),
[motor](../packages/assistant/src/engine.ts),
[telegram](../apps/worker/src/telegram.ts))

## 07/12/2026 — Rótulos funcionais no painel

Navegação, títulos, botões e contadores do painel usam termos funcionais em todos os níveis da
persona ("Plano Quinquenal" virou "Tarefas", "Assembleia Geral" virou "Resumo", "Arquivo Nacional"
virou "Fotos" etc.); o tema fica só em saudações, textos de apoio e avisos de ação. O bot deixa de
citar o "Plano Quinquenal" e mostra "Compartilhada" em listas e lembretes. Branch
`feat/rotulos-funcionais-painel`.
([rótulos do painel](../packages/persona/src/panel.ts),
[lembretes](../packages/persona/src/reminders.ts), [persona](persona.md))

## 07/12/2026 — Agenda da semana (segunda a domingo) agrupada por dia e cartões com divisórias horizontais

`/agenda` passa a mostrar apenas os compromissos da semana atual (segunda a domingo): os de hoje
ficam dentro do cartão e os dos próximos dias (até domingo) vêm agrupados sob cada data (`ter.,
08/12`, `qui., 10/12`), só com horário e título — sem repetir data nem "Agenda" em cada linha. Os
cartões ganham divisórias horizontais (`──`) para separar cabeçalho e áreas sem a barra vertical
à esquerda (`│`). Branch `feat/agenda-semana-card-horizontal`.
([cartão](../packages/persona/src/card.ts),
[semana](../packages/shared/src/time.ts),
[respostas](../packages/assistant/src/replies.ts),
[motor](../packages/assistant/src/engine.ts))

## 07/12/2026 — Cartões e mensagens do bot mais limpos e arejados

Remove as bordas de desenho (`┌│└`) dos cartões, limita a no máximo um emoji por bloco (no
cabeçalho do cartão), limpa emojis repetidos das linhas de fatos, listas, resumo e lembretes, e
adiciona linhas em branco entre blocos e entre itens nos cartões de lote (com `Agenda` ou `Casa`
uma única vez no cabeçalho quando todos os itens são do mesmo módulo). Vale nos três níveis da
persona e no modo neutro. Branch `feat/cards-mensagens-arejadas`.
([cartão](../packages/persona/src/card.ts),
[resultados](../packages/persona/src/results.ts),
[lembretes](../packages/persona/src/reminders.ts),
[respostas](../packages/assistant/src/replies.ts),
[persona](persona.md))

## 07/12/2026 — Respostas menos poluídas e botões de confirmação e desfazer

Enxuga os textos de revisão, perguntas de rascunho/lote e avisos de erro (tira rodapés repetidos e
exemplos longos, com linha em branco entre blocos) e adiciona botões inline no Telegram
(`a:<código>:<token>`) e no chat do painel para confirmar (`Criar`/`Descartar`, `Sim`/`Não`,
`Desligar dicas`/`Manter`), responder perguntas (`Sem prazo`, `Sem horário`, `Agenda`/`Casa`,
`Pular item`, `Cancelar`, escolhas numeradas) e `Desfazer` após criar/alterar. Cada cartão e cada
`Desfazer` leva um token salvo em `assistant_state`, então clicar em um botão antigo não age e
remove o teclado anterior. Branch `feat/mensagens-limpas-botoes`.
([motor](../packages/assistant/src/engine.ts),
[respostas](../packages/assistant/src/replies.ts),
[Telegram](../apps/worker/src/telegram.ts),
[chat do painel](../apps/web/src/pages/ChatPage.tsx))

## 07/12/2026 — Instruções e mensagens de uso mais claras para iniciantes

Reescreve `/ajuda`, os 7 temas de ajuda (incluindo `ajuda lembretes`, antes fora da lista), as
boas-vindas, a vinculação do Telegram (passo a passo numerado + guia inicial com botão do painel) e
a página **Primeiros passos** (novo cartão "Como funciona em 3 passos", exemplos de Agenda pessoal,
Tarefas da casa e vários itens numa mensagem). Também reconhece "como usar" e "comandos" direto nas
regras e melhora as descrições do menu `/` do Telegram. Branch `feat/mensagens-ajuda-claras`.
**Opcional após deploy: rode `npm run telegram:webhook -- set <url>` para atualizar o menu `/` do
Telegram.**
([respostas](../packages/assistant/src/replies.ts),
[boas-vindas](../packages/assistant/src/training.ts),
[Telegram](../apps/worker/src/telegram.ts),
[Primeiros passos](../apps/web/src/pages/GetStartedPage.tsx))

## 07/12/2026 — Responder vários itens do lote numa mensagem, sem perder o lote

Com um lote aberto, "item 3 às 15h e item 4 às 20h" ou "1 às 8h, 2 sem aviso" muda cada item
citado, em vez de ser lido como um pedido novo e descartar o lote. Com uma pergunta aberta,
"item N ..." muda aquele item. Se a mensagem não for entendida (IA fora do ar ou resposta
inválida), o lote ou rascunho continua aberto e o bot repete a pergunta. Branch
`fix/lote-respostas-varios-itens`. ([motor](../packages/assistant/src/engine.ts))

## 07/12/2026 — Cadeia de IA mais resiliente (Groq → Gemini leve → Workers AI Gemma 4)

Adiciona a Groq (plano gratuito, sem cartão, segredo opcional `GROQ_API_KEY`) na ponta da cadeia
com `openai/gpt-oss-120b`, `qwen/qwen3.8-27b` e `openai/gpt-oss-20b` (12 s total, JSON Schema). No
Gemini, sai o `gemini-4-hydrogen` (gargalo de 20/dia e 503) e entram `gemini-3.5-flash-lite`,
`gemma-4-26b-a4b-it` e `gemini-3.1-flash-lite` com `thinking_level: minimal` e timeouts balanceados
(10 s cada, 22 s total). No Workers AI, troca o Llama 3.3 70B pelo `@cf/google/gemma-4-26b-a4b-it`
com raciocínio desligado (`enable_thinking: false`) e suporte a resposta no formato OpenAI. Branch
`feat/ia-groq-gemma`.
([modelo](../packages/assistant/src/model.ts), [Worker](../apps/worker/src/index.ts),
[decisões](architecture.md))

## 07/12/2026 — Gemini como IA principal do bot

Com o segredo `GEMINI_API_KEY`, o bot usa o Gemini (plano gratuito) para entender o que as regras
não entendem, inclusive vários itens numa mensagem: primeiro o `gemini-4-hydrogen` (20 pedidos por
dia) e, se ele recusar ou demorar, o `gemini-3.5-flash-lite` e o `gemini-3.1-flash-lite` (500 por
dia cada), em até 30 s no total. Depois disso, o Workers AI assume (8 s). Enquanto espera, o
Telegram mostra "digitando…". A conversa não fica guardada no Google
(`store: false`), mas no plano gratuito o Google pode usar e ler o conteúdo enviado (decisão D4
revista). Branch `feat/gemini`.
([modelo](../packages/assistant/src/model.ts), [Worker](../apps/worker/src/index.ts),
[decisões](architecture.md))

## 07/12/2026 — Vários lembretes ou tarefas numa mesma mensagem

"Me lembra de X às 9h, Y às 14h e Z de noite" (ou um item por linha) não vira mais um item só com o
texto inteiro: mensagens com mais de uma linha, dois horários ou dois dias vão direto à IA, que
devolve até 10 itens (datas sempre por `parseWhen`, sem prazo inventado). O bot pergunta o que falta
item a item e mostra um cartão único numerado; dá para mudar ("2 às 16h", "2 na agenda") ou tirar
("tirar 2"). O "sim" grava o lote numa transação só (`create_tasks`), e "desfazer" cancela o lote
inteiro. Sem IA, o bot pede um item por mensagem. Entrada da IA passou de 500 para 1000 caracteres.
Branch `feat/varios-itens-mensagem`. **Aplique a migração `20261207100000_task_batches` no
Supabase antes do deploy do Worker.**
([banco](../supabase/migrations/20261207100000_task_batches.sql),
[motor](../packages/assistant/src/engine.ts), [modelo](../packages/assistant/src/model.ts),
[regras](../packages/assistant/src/rules.ts), [testes](../packages/assistant/src/engine.test.ts))

## 07/12/2026 — Bot pergunta o que falta e confirma no cartão antes de criar

Criar pela conversa (Telegram e painel) agora abre um rascunho: o bot pergunta um campo por vez
(o que lembrar, dia e horário) e mostra um cartão `· revisar`. Só grava com "sim". Na Agenda, o
horário é obrigatório; na casa, ele pergunta o prazo e aceita "sem prazo"/"sem horário". Com
horário, o aviso sugerido é 1 h antes, e dá para editar no cartão ("às 16h", "avisa 30 min antes",
"sem aviso", "nome: …"). Um "sim" repetido não duplica. O passo 1 do Treino continua direto.
Branch `feat/rascunho-confirmacao-conversa`.
([motor](../packages/assistant/src/engine.ts), [regras](../packages/assistant/src/rules.ts),
[cartão](../packages/assistant/src/replies.ts), [testes](../packages/assistant/src/engine.test.ts),
[Telegram](telegram.md))

## 04/12/2026 — Avisos do Telegram configuráveis por compromisso

No formulário de tarefa e de compromisso, **Avisos no Telegram** passa a ter dois modos: "Padrão das
minhas Preferências" (como antes, mais os avisos marcados) ou "Escolher para este item", em que só
saem os avisos marcados, sem 24 h antes nem atraso diário, com a opção "Na hora do prazo". Além dos
atalhos (15 min, 1 h, 3 h, 1 dia, 2 dias), dá para informar qualquer antecedência de 5 minutos a 7
dias (até 3). Sem nenhum aviso, o item fica em silêncio. A série recorrente herda a escolha e
"Desfazer" a restaura. Branch `feat/avisos-por-compromisso`. **Aplique a migração
`20261204150000_alert_settings` no Supabase antes do deploy do Worker.**
([banco](../supabase/migrations/20261204150000_alert_settings.sql),
[formulário](../apps/web/src/components/TaskForm.tsx),
[testes](../packages/db/src/reminders-before.test.ts), [arquitetura](architecture.md))

## 30/11/2026 — Menu hambúrguer e botões do calendário no celular

Em telas de até 860px o menu do topo vira hambúrguer (`aria-expanded`/`aria-controls`): abre em
lista vertical, fecha ao navegar e com Esc (o foco volta ao botão); no desktop nada muda. Até
640px, os botões de criar ocupam a largura em uma linha, Semana/Mês e ‹ Hoje › ficam juntos e o
período fica centralizado abaixo. Branch `fix/menu-mobile`.
([topo](../apps/web/src/App.tsx), [estilos](../apps/web/src/styles.css))

## 30/11/2026 — Botões no lembrete do Telegram

Todo lembrete leva "✅ Concluir", "⏰ Adiar 1 h" e "📅 Amanhã". Concluir resolve a tarefa com um
toque; adiar só adia o aviso da pessoa (1 h depois ou 09:00 do dia seguinte), sem mudar o prazo nem
a recorrência, e os avisos automáticos da mesma tarefa ficam em silêncio até lá. Toque repetido não
duplica nada; um lembrete antigo informa que a tarefa já foi concluída, foi cancelada ou mudou, e
só o link da tarefa fica na mensagem. Ainda corrige "Venceu ontem" em aviso de atraso no mesmo dia
do prazo. Branch `feat/lembrete-botoes-telegram`. **Depois do deploy, rode
`npm run telegram:webhook -- set <url>` para o bot receber o toque nos botões.** Migração
`20261130160000_reminder_actions`. ([banco](../supabase/migrations/20261130160000_reminder_actions.sql),
[webhook](../apps/worker/src/telegram.ts), [envio](../apps/worker/src/reminders.ts),
[testes](../packages/db/src/reminder-actions.test.ts))

## 30/11/2026 — Totais corretos no resumo do painel e do bot

Os contadores do resumo (pendentes, atrasadas, vencem na semana, concluídas na semana e conclusões
por pessoa) vêm de uma consulta agregada por casa, `task_counts()`, em vez do tamanho de listas
limitadas a 200. As janelas de semana e prazo usam o fuso da casa (semana começa no domingo). O
painel faz uma chamada (`GET /api/summary`) mais as prévias limitadas (5 atrasadas, 10 "comigo"); o
bot usa o mesmo serviço. Itens pessoais e de treino ficam de fora. Teste com mais de 200 tarefas e
bordas de fuso em [tasks.test.ts](../packages/db/src/tasks.test.ts). Branch `fix/totais-resumo`.
([migração](../supabase/migrations/20261130150000_task_counts.sql),
[painel](../apps/web/src/pages/SummaryPage.tsx), [bot](../packages/assistant/src/engine.ts))

## 30/11/2026 — Criar tarefa e compromisso em modal no calendário

Os botões **Nova tarefa** (casa) e **Novo compromisso** (Agenda) do calendário abrem o formulário
num modal (`?novo=tarefa|compromisso`), sem sair da página: ao criar, o modal fecha, o calendário
recarrega e o aviso com "Desfazer" aparece; "Voltar", Esc e o × só fecham. Ctrl/Cmd+clique ainda
abre a página de criação. ([calendário](../apps/web/src/pages/CalendarPage.tsx),
[criação](../apps/web/src/pages/NewTaskPage.tsx))

## 30/11/2026 — Detalhes do calendário em modal

Clicar em uma tarefa ou compromisso do calendário abre um modal na mesma página, com os dados, as
fotos, o histórico e as ações Concluir, Reabrir, Editar e Cancelar (o formulário é o do módulo do
item). O item vai na URL (`?item=`), então modo, data e `?ver=` se mantêm; Esc, o × ou o clique no
fundo fecham, o foco fica preso no modal e volta ao item; cancelar fecha o modal, e a lista recarrega
sozinha. Em telas pequenas ocupa a tela inteira; Ctrl/Cmd+clique ainda abre a página.
([modal](../apps/web/src/components/Modal.tsx), [calendário](../apps/web/src/pages/CalendarPage.tsx),
[detalhes](../apps/web/src/pages/TaskDetailsPage.tsx))

## 30/11/2026 — Próxima pendência em cartão nas listas "tarefas" e "agenda"

No bot, "tarefas" (e `/pendentes`, "lista"...) abre com o cartão **📋 TAREFA · próxima** (só da
casa) e "agenda" com **📅 COMPROMISSO · próximo** (só da pessoa); a lista numerada continua logo
abaixo, então "feito 1" segue valendo. ([engine](../packages/assistant/src/engine.ts),
[respostas](../packages/assistant/src/replies.ts))

## 30/11/2026 — Épico: Módulos Casa e Secretário pessoal

A **Casa** (tarefas domésticas, compartilhadas) e o **Secretário pessoal** (compromissos e
lembretes privados, a "Agenda") vivem no mesmo projeto, banco, Worker, bot e painel (decisão D8 em
[architecture.md](architecture.md)). Migrations do épico, em ordem: `20261130100000_task_modules`,
`20261130110000_remind_before`, `20261130130000_appointment_fields` e
`20261130140000_reminder_details`. Depois do deploy, rode `npm run telegram:webhook -- set <url>`
para atualizar o menu do bot.

- **[DOCS] Decisões D8 e D9** — branch `docs/decisao-modulos`. Módulos lógicos em vez de apps
  separados, modelo de privacidade (isolamento nas funções SQL), regra para código novo, cartões
  de texto puro e comandos do bot. ([arquitetura](architecture.md), [Telegram](telegram.md))
- **[UX] Cartões e tom de secretário nas mensagens** — PR #8, `feat/mensagens-card`. Confirmações,
  detalhes e lembretes do bot em cartão com cabeçalho (`📋 TAREFA`, `📅 COMPROMISSO`,
  `⏰ LEMBRETE`); compromissos sem tema, com local e "levar/preparar", e botão para `/agenda/:id`.
  Migration `20261130140000_reminder_details.sql`. ([cartão](../packages/persona/src/card.ts),
  [lembretes](../packages/persona/src/reminders.ts), [persona](persona.md))
- **[UX] Calendário com Casa e Agenda, cores e legenda** — PR #7, `feat/calendario-agenda`. Os
  dois módulos no calendário, Agenda com borda azul e 📅, legenda que filtra (`?ver=casa|agenda`)
  e selo "📅 Agenda" nas listas. ([calendário](../apps/web/src/pages/CalendarPage.tsx))
- **[IA] Roteamento do bot entre os módulos** — PR #6, `feat/bot-agenda`. "me lembra de…" cria
  item pessoal; em dúvida o bot pergunta "Agenda ou casa?"; avisos antes do prazo pelo bot;
  `/agenda` (pessoal) e `/hoje` (casa). ([regras](../packages/assistant/src/rules.ts),
  [motor](../packages/assistant/src/engine.ts))
- **[UX] Duas áreas no painel: "Casa" e "Agenda"** — PR #5, `feat/modulos-casa-pessoal`. Área
  `/agenda`, formulário sem campos da casa e "Avisar antes do prazo" nos dois módulos.
  ([agenda](../apps/web/src/pages/AgendaPage.tsx))
- **[FEAT] Campos de compromisso no módulo pessoal** — PR #5. `location` e `preparation` só para
  itens pessoais, com criar, editar e desfazer. Migration `20261130130000_appointment_fields.sql`.
- **[BACKEND] Lembrete com antecedência configurável** — PR #5. `remind_before_minutes` (até 3
  avisos, de 5 min a 7 dias) respeitando fuso e silêncio. Migration `20261130110000_remind_before.sql`.
- **[BACKEND] Separar tarefas por módulo e dono** — PR #5. `module` e `owner_member_id` em
  `tasks`, com isolamento em consultas, comandos, fotos, recorrência e lembretes. Migration
  `20261130100000_task_modules.sql`.

## 27/11/2026 — Clareza das mensagens e da conversa com o bot

- **[UX] Melhorar a clareza das mensagens e da conversa com o bot** — PR #3,
  `feat/clareza-mensagens`. Confirmações no Telegram e no painel citam a tarefa e o que mudou;
  "já estava" e "nada mudou" não oferecem "Desfazer"; falha recusada diz o motivo e que nada foi
  alterado; resposta perdida orienta a conferir antes de repetir.
  ([confirmações](../packages/persona/src/results.ts), [falhas](../packages/persona/src/panel.ts))
