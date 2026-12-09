# CLAUDE.md — contexto para IA

> Atualize este arquivo na mesma PR sempre que mudar arquitetura, rotas, funções SQL, comandos,
> variáveis ou convenções. Detalhe longo mora em `docs/` (não duplique aqui).

## 1. Visão geral

- "Camarada Ho Chi Miau": assistente doméstico para **duas pessoas** (uma casa, uso privado).
- Tarefas da casa (responsável, prazo, recorrência, fotos) + Agenda pessoal (compromissos privados).
- Canais: bot do Telegram (linguagem natural pt-BR) e painel web React. Lembretes via Cron → Telegram.
- Persona "gato comunista" com 3 intensidades (`off`/`light`/`full`); só muda texto, nunca dados.
- Princípio: **o banco é a fonte da verdade**; regras de negócio em funções SQL. Custo R$ 0 (só planos grátis).

## 2. Stack

| Camada      | Tecnologia                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linguagem   | TypeScript ^6 estrito (`tsconfig.base.json`: `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, imports com `.ts`)                                                                                                                                                                                                                                                                                                                                                    |
| Runtime     | Node ≥ 22 (CI usa 24); monorepo **npm workspaces**                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Backend     | Cloudflare Worker (wrangler ^4), `jose` p/ JWT; serve também o painel (assets)                                                                                                                                                                                                                                                                                                                                                                                               |
| Front       | React 19 + Vite 8, sem router lib, sem lib de estado; `@supabase/auth-js` só p/ login                                                                                                                                                                                                                                                                                                                                                                                        |
| Banco       | Supabase Postgres (PostgREST RPC), Auth, Storage privado (`task-photos`)                                                                                                                                                                                                                                                                                                                                                                                                     |
| Validação   | zod ^4 (`packages/db`, `packages/assistant`)                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| IA          | Groq API (plano gratuito, segredo `GROQ_API_KEY`): `openai/gpt-oss-120b`, `qwen/qwen3.8-27b` e `openai/gpt-oss-20b` (12 s total, `GROQ_BUDGET_MS`); Gemini API (segredo `GEMINI_API_KEY`): `gemini-3.5-flash-lite`, `gemma-4-26b-a4b-it` e `gemini-3.1-flash-lite` com `thinking_level: minimal` (22 s total, `GEMINI_BUDGET_MS`); Workers AI (binding `AI`, `@cf/google/gemma-4-26b-a4b-it`, 12 s) de reserva; todos opcionais. Telegram mostra "digitando…" (`withTyping`) |
| Testes      | Vitest ^5; PGlite (Postgres em memória) roda as migrations reais; jsdom no web                                                                                                                                                                                                                                                                                                                                                                                               |
| Lint/format | ESLint 10 (typescript-eslint strict + react-hooks), Prettier (single quote, 100 col)                                                                                                                                                                                                                                                                                                                                                                                         |

## 3. Estrutura de pastas

```text
apps/worker/src/      Worker: index.ts (entry, fetch+scheduled, DI), api.ts (rotas /api),
                      auth.ts (JWKS), telegram.ts (webhook + TelegramPort), reminders.ts (Cron),
                      storage.ts (Supabase Storage + detecção de tipo de imagem)
apps/worker/wrangler.jsonc  assets, vars públicas, binding AI, crons
apps/web/src/         Painel: App.tsx (shell, login, rotas, runAction/undo), pages/, components/,
                      lib/api.ts (cliente HTTP), lib/app-context.ts, lib/router.tsx, lib/auth.ts
apps/web/public/_headers  CSP e headers de segurança
packages/shared/      Fuso horário (time.ts) e normalização de texto (text.ts)
packages/db/          Cliente PostgREST (client.ts), serviços zod→RPC (tasks, members, photos,
                      reminders, assistant-state), testing.ts (PGlite + fixture)
packages/assistant/   Conversa: rules.ts (regex pt-BR), model.ts (Gemini + Workers AI), engine.ts
                      (dispatch/estado), intents.ts (schema), replies.ts, agenda-card.ts, training.ts, dates.ts
packages/persona/     Textos: panel.ts (rótulos/erros), results.ts (confirmações), reminders.ts,
                      card.ts (cartão do Telegram)
supabase/migrations/  Esquema + funções SQL (fonte da verdade, ordem por nome)
supabase/seed.sql     Dados fictícios
scripts/              telegram-webhook.mjs, backup.mjs (leem apps/worker/.dev.vars)
docs/                 architecture.md (decisões/regras), operacao.md, telegram.md, persona.md,
                      onboarding.md, concluidos.md, plano_assistente_domestico_ia.md
backups/              Saída do backup (gitignored, contém dados reais — não ler/commitar)
```

Dependências entre pacotes: `shared` ← `persona` ← `db` ← `assistant` ← `worker`; `web` usa
`db` (só tipos), `persona`, `shared`. Pacotes exportam `src/*.ts` direto (sem build).

## 4. Arquitetura

```text
Navegador ─/api/*──> Worker api.ts ─> verifyToken (JWKS) ─> members.getContext(auth_user_id)
                      ─> serviço packages/db (zod) ─> PostgrestDbClient.call('fn', {p_*}) ─> RPC SQL
Telegram ─/telegram/webhook─> telegram.ts (secret header) ─> member por telegram_user_id
                      ─> assistant.handle({member,text,key}) ─> rules → (IA) → engine → serviços db
Cron */5 ─> runReminders (claim_reminders lote 20 → Telegram → finish_reminder) + runSummaries (claim_summaries → Telegram → finish_summary) + runHealthAlerts (claim_health_alerts → Telegram ao dono)
Cron 0 6 * * * ─> runDailyCleanup (cleanup_reminders + cleanup_tutorial_tasks + cleanup_health_alerts + cleanup_summaries)
Resto ─> env.ASSETS (SPA, not_found → index.html)
```

- `index.ts` monta dependências por request (`buildDeps`/`buildTelegramDeps`); sem segredos → API 503 `not_configured`, webhook 503.
- Casa e pessoa **sempre** vêm do banco (token → `household_members.auth_user_id`), nunca do corpo.
- Resultado estruturado `{ok, event, task, changes, replayed}` → `packages/persona` gera o texto (bot e painel usam os mesmos textos).
- Assistente: `parseRules` primeiro; só se retornar `null` e houver IA chama o modelo (`createModelChain`: Groq → Gemini → Workers AI; só avança se o provedor anterior estiver fora — erro, 429/503, tempo ou JSON quebrado; "não entendi" não aciona a reserva); saída da IA é revalidada (`toIntent`). Estado de conversa (última lista, pendência de confirmação, rascunho de criação e tokens `token`/`undoToken` dos botões) em `assistant_state` via `get/set_assistant_state`. Criar pela conversa sempre passa por rascunho → perguntas do que falta → cartão `· revisar` → "sim" (ou botão `✅ Criar`); respostas podem incluir `actions` (botões inline `a:<código>:<token>` no Telegram via `handleAction`, e botões clicáveis no chat do painel). Mensagem com vários pedidos (`looksCompound`) vai direto à IA, que devolve `items[]`; o lote (`pending.kind = 'batch'`) é gravado por `create_tasks` numa transação e desfeito inteiro.
- Painel: `runAction(fn(key), event)` em `App.tsx` gera `Idempotency-Key` (UUID), mostra toast com "Desfazer" e incrementa `version` (recarrega consultas via `useLoad`).
- Fotos: painel reduz p/ 1600px JPEG (`lib/image.ts`) → Worker valida bytes reais → upload no Storage → `add_task_photo`; se falhar/replay, apaga o arquivo. Leitura por URL assinada 15 min.

## 5. Modelo de dados

Migrations: `supabase/migrations/*.sql`. Tabelas (todas com RLS ligado e **sem políticas**):

| Tabela                  | Papel / campos-chave                                                                                                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `households`            | casa; `timezone`, `quiet_start/end`, `overdue_reminder_time/days`                                                                                                                                                         |
| `household_members`     | pessoa; `auth_user_id`, `telegram_user_id`, `telegram_chat_id`, `role`, `is_active`, `persona_intensity`, `guidance_mode`, `tutorial_step/paused`, `tips_seen`, `remind_due/overdue/before_24h`, `daily/weekly_summary_*` |
| `tasks`                 | `module` (`home`/`personal`), `owner_member_id`, `assigned_to_member_id` (null = coletiva), `due_at`, `status`, `is_tutorial`, `remind_before_minutes int[]`, `location`, `preparation`, `recurrence_rule_id`             |
| `task_recurrence_rules` | frequency/interval/by_weekday/day_of_month/local_time; cada ocorrência é uma task                                                                                                                                         |
| `task_events`           | histórico imutável; `seq` (identity) ordena; `undone` + `undoes_event_id`                                                                                                                                                 |
| `task_photos`           | `storage_path` `<casa>/<tarefa>/<foto>.<ext>`; soft delete `deleted_at/by`                                                                                                                                                |
| `processed_messages`    | idempotência (`provider`, `provider_message_id`) + resultado salvo                                                                                                                                                        |
| `assistant_state`       | estado da conversa por membro                                                                                                                                                                                             |
| `telegram_link_codes`   | código de vínculo (hash SHA-256, 15 min, uso único)                                                                                                                                                                       |
| `reminder_deliveries`   | fila/histórico de lembretes; `deduplication_key` única, `offset_minutes`, `task_due_at`                                                                                                                                   |
| `summary_deliveries`    | fila/histórico de resumos automáticos (`daily`/`weekly`) e agenda pessoal do dia (`agenda`); `deduplication_key` única por pessoa/tipo/dia                                                                                |
| `system_alerts`         | alertas operacionais deduplicados por casa/tipo/dia (`repeated_failures`, `no_reminders_24h`, `household_inactive`)                                                                                                       |

- FKs compostas `(household_id, id)` impedem misturar casas.
- `is_overdue` é **calculado**, nunca gravado. Datas em UTC (`timestamptz`); exibição no fuso da casa.
- Funções SQL públicas (RPC) = lista `DB_FUNCTIONS` em `packages/db/src/client.ts`. Helpers internos começam com `_` (`_fail`, `_idem_begin/_finish`, `_task_json`, `_spawn_next_occurrence`, `_reminder_candidates*`, `_quiet_*`).
- A **versão vigente** de uma função é a da migration mais recente que a redefine (várias usam `drop function` + `create function` ao mudar assinatura). Ex.: `create_task` atual em `20261130130000_appointment_fields.sql`; `claim_reminders` em `20261130160000_reminder_actions.sql`.

## 6. Convenções do código

- Idioma: código/identificadores em inglês; comentários, textos, docs e commits em **pt-BR**.
- Serviços db: `createXService(db)` → métodos camelCase validam com zod (`parse` → `DomainError('invalid_input')`) e chamam RPC com args `p_snake_case`.
- Erros:
  - SQL: `_fail('codigo')` → `P0001` → `toDomainError` → `DomainError(code)` (só códigos `^[a-z_]+$`). Violações de constraint → `invalid_input`; resto → `db_error`.
  - Resultado de negócio volta como `{ok:false, error}` (não exceção): `task_not_found`, `undo_conflict`, `task_already_completed`...
  - API: `STATUS_BY_ERROR` em `apps/worker/src/api.ts` mapeia código → HTTP; `{ok:false}` sem mapeamento → 409; inesperado → 500 genérico.
  - Texto de erro ao usuário: `errorMessage`/`failureMessage` (`packages/persona/src/panel.ts`); distinguir falha certa × `uncertain` (resposta perdida).
- Logging: só `console.warn`/`console.error` (lint proíbe `log`) com **código de evento**, nunca dados/segredos (`api_error`, `telegram_error`, `reminders`, `cleanup`, `photo_remove_failed`).
- Idempotência obrigatória em toda escrita: chave `web:<uuid>`, `telegram:<chat>:<msg_id>`, `system:...` (regex em `packages/db/src/tasks.ts`).
- Ports/adaptadores p/ testabilidade: `TelegramPort`, `PhotoStorage`, `DbClient`, `ChatModel`, `AuthPort`, `TokenVerifier`.
- Spread condicional `...(cond && {k})` em vez de `k: undefined` (por `exactOptionalPropertyTypes`).
- Testes: `*.test.ts(x)` ao lado do arquivo. Testes de db/worker usam `createTestDb()` + `PgliteDbClient` + `createFixture()` (`@camarada/db/testing`; casa com Ana/owner, Pedro, inativo e casa vizinha). Web usa `Api` fake e Testing Library (`apps/web/src/App.test.tsx`). JWT de teste com chaves ES256 locais.

## 7. Comandos (raiz)

| Ação                | Comando                                                                                                           |
| ------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Instalar            | `npm install` (CI: `npm ci`)                                                                                      |
| Tudo do CI          | `npm run check` (format:check → lint → typecheck → test → build)                                                  |
| Dev (Worker+painel) | `npm run dev` → http://localhost:8787                                                                             |
| Só painel (HMR)     | `npm run dev -w apps/web` (5173, proxy `/api` → 8787)                                                             |
| Testes              | `npm test`; um pacote: `npm test -w packages/db`; web isolado: `cd apps/web; npx vitest run`                      |
| Typecheck           | `npm run typecheck` (worker roda `wrangler types` antes)                                                          |
| Lint / format       | `npm run lint` / `npm run format`                                                                                 |
| Build painel        | `npm run build` → `apps/web/dist`                                                                                 |
| Deploy              | `npm run deploy -w apps/worker` (só com pedido explícito)                                                         |
| Migrar (real)       | SQL Editor do Supabase ou `supabase.exe db push --db-url <url>` — **antes** do deploy                             |
| Cron local          | `cd apps/worker; npx wrangler dev --test-scheduled` + `curl "http://localhost:8787/__scheduled?cron=*/5+*+*+*+*"` |
| Webhook Telegram    | `npm run telegram:webhook -- info` / `set <url>` / `delete`                                                       |
| Backup              | `npm run backup` (`-- --photos` inclui fotos)                                                                     |

## 8. Variáveis de ambiente

| Nome                                                 | Onde                                                  | Propósito                                      |
| ---------------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------- |
| `SUPABASE_URL`                                       | `apps/worker/.dev.vars` / `wrangler secret`           | Projeto Supabase (RPC, Storage, JWKS)          |
| `SUPABASE_SECRET_KEY`                                | idem (secreta)                                        | Chave `sb_secret_` (ou JWT legado `eyJ`)       |
| `TELEGRAM_BOT_TOKEN`                                 | idem (secreta)                                        | API do bot; sem ela Cron só faz limpeza        |
| `TELEGRAM_WEBHOOK_SECRET`                            | idem (secreta)                                        | Header `X-Telegram-Bot-Api-Secret-Token`       |
| `TELEGRAM_BOT_USERNAME`                              | `vars` em `wrangler.jsonc`                            | Link `t.me/<bot>?start=<código>`               |
| `PANEL_URL`                                          | `vars` (precisa `https://`)                           | Link do painel no bot/lembretes                |
| `APP_ENV`                                            | `vars` (deploy força `production`)                    | Ambiente                                       |
| `PHOTO_MAX_BYTES`                                    | `vars`                                                | Limite de foto (padrão 5 MB)                   |
| `AI` (binding)                                       | `wrangler.jsonc`                                      | Workers AI; ausente → só regras                |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` | `apps/web/.env.local` (públicas, embutidas no build)  | Login no painel                                |
| `GROQ_API_KEY`                                       | `apps/worker/.dev.vars` / `wrangler secret` (secreta) | Groq principal; ausente → Gemini / Workers AI  |
| `GEMINI_API_KEY`                                     | `apps/worker/.dev.vars` / `wrangler secret` (secreta) | Gemini (reserva da Groq); ausente → Workers AI |

`ASSETS` é binding de assets. Tipos do `Env`: `apps/worker/src/index.ts`; `worker-configuration.d.ts` é **gerado** (`wrangler types`, gitignored).

## 9. Integrações externas

Projeto Supabase de produção: `camarada_secretario_miau` (único; não há homologação — local e produção usam o mesmo banco).

| Serviço            | Onde no código                                                                                                                                           | Notas                                                                                                               |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Supabase PostgREST | `packages/db/src/client.ts` (`/rest/v1/rpc/<fn>`, header `apikey`)                                                                                       | Só no servidor                                                                                                      |
| Supabase Auth      | `apps/worker/src/auth.ts` (JWKS `/auth/v1/.well-known/jwks.json`, aud `authenticated`); `apps/web/src/lib/auth.ts` (login, sessão no localStorage)       | Sem cadastro público                                                                                                |
| Supabase Storage   | `apps/worker/src/storage.ts` (bucket privado `task-photos`, URLs assinadas)                                                                              | Bucket criado em `20261026180000_task_photos.sql`                                                                   |
| Telegram Bot API   | `apps/worker/src/telegram.ts` (`createTelegramClient`, webhook, callbacks `r:<c\|h\|t>:<id>` e `a:<código>:<token>`); `scripts/telegram-webhook.mjs`     | Sem `parse_mode` por padrão (`HTML` escapado em `/agenda` e listas de tarefas); só chat privado de membro vinculado |
| Groq API           | `packages/assistant/src/model.ts` (`createGroqModel`, `POST /openai/v1/chat/completions`, `json_schema`)                                                 | Plano free sem cartão; não treina nos prompts; ZDR opcional                                                         |
| Gemini API         | `packages/assistant/src/model.ts` (`createGeminiModel`, `POST /v1beta/interactions`, header `x-goog-api-key`, `store: false`, `thinking_level: minimal`) | Plano free: Google pode usar o conteúdo (decisão D4)                                                                |
| Workers AI         | `packages/assistant/src/model.ts` (`createWorkersAiModel`, `@cf/google/gemma-4-26b-a4b-it`, `enable_thinking: false`)                                    | Máx. 1000 chars de entrada; 10k neurons/dia; Zero Data Ret.                                                         |
| Cloudflare Cron    | `wrangler.jsonc` `triggers.crons` + `runScheduled` em `index.ts`                                                                                         | `CLEANUP_CRON = '0 6 * * *'` deve casar com o wrangler                                                              |

## 10. Armadilhas e decisões

- **Nova função SQL chamada pelo TS precisa entrar em `DB_FUNCTIONS`** (`packages/db/src/client.ts`); senão `invalid_input`/erro no PGlite.
- **Permissões**: toda função nova precisa `revoke execute ... from public, anon, authenticated` e `grant ... to service_role` (padrão no fim de cada migration, com `do $$ if exists pg_roles`). Funções existentes são `language plpgsql` + `set search_path = public, pg_temp` (sem `security definer`; rodam como `service_role`).
- **Nunca edite migration já aplicada**; crie nova. Ao mudar assinatura: `drop function` + `create function` e reaplicar revoke/grant.
- Migrations rodam no PGlite (Postgres 18) nos testes mas produção é Supabase (15+): não use recursos novos.
- **Privacidade da Agenda vem das funções SQL**, não da RLS (Worker usa service role). Toda leitura/escrita em `tasks` deve filtrar `module = 'home' or owner_member_id = <ator>`; item alheio responde `task_not_found` (fotos: `photo_not_found`). Padrão de `list_tasks` é só `home`. Testes: `packages/db/src/modules.test.ts`.
- Itens `personal`: sem responsável, sem `is_tutorial`; `location`/`preparation` só em `personal` (check no banco).
- Desfazer: ordena por `task_events.seq`, não por timestamp. Evento compensatório `undone`; nada é apagado. Lote (`task_events.batch_id`) é desfeito inteiro; `undo_last_action` aceita alvo opcional (`p_task_id`, `p_batch_id`, `p_expected_updated_at`) em `20261208100000_targeted_undo.sql`, usado pelos botões "Desfazer" do painel e do assistente para nunca alterar outra tarefa.
- Recorrência: próxima ocorrência nasce ao concluir/cancelar; índice único `(recurrence_rule_id, due_at)` evita duplicar. Dia 29–31 → último dia do mês.
- Lembretes: silêncio efetivo começa 30 min antes de `quiet_start` (Cron de 5 min). Reserva com `for update skip locked` (10 min). `finish_reminder` confere `p_attempt` (tentativa expirada não sobrescreve a atual), faz retry 2/4/8/16 min (máx. 5 tentativas) respeitando `retry_after` em 429; 400/403 = definitivo. Variante de texto escolhida por hash da chave (retry repete a frase).
- Botões do lembrete exigem `callback_query` em `allowed_updates` → após deploy rodar `npm run telegram:webhook -- set <url>`.
- Telegram: erro no processamento → 502 para o Telegram reenviar (seguro por idempotência).
- Totais do resumo vêm de `task_counts()` (banco), não de contar listas limitadas.
- CPU do Worker limitada a 10 ms (plano grátis): evite trabalho pesado; nada de R2/Queues/DO/recursos pagos (D7).
- Supabase rejeita chave secreta com User-Agent de navegador (PowerShell 5.1 `Invoke-WebRequest`); use `curl.exe -A "camarada-ops/1.0"` ou Node.
- Não use `npx supabase ... --db-url` com senha (vaza em log).
- `apps/web/vite.config.ts`: `pool: 'threads'` e `fileParallelism: false` por timeouts no Windows — não remover.
- `fetch` no `PostgrestDbClient` é embrulhado para evitar "Illegal invocation" no Workers.
- npm 12 bloqueia install scripts: só `esbuild`/`workerd` liberados em `allowScripts` (versão fixa) no `package.json` raiz; atualizar ao subir wrangler.
- Backup (`scripts/backup.mjs`) exporta `task_events` por `seq`, gera `manifest.json`, sinaliza cópia parcial (exit 1) e tem teste de restauração em PGlite (`packages/db/src/backup-restore.test.ts`).
- Arquivos órfãos no Storage não são varridos (BACKLOG).
- CSP em `apps/web/public/_headers`: sem scripts/estilos inline; novos domínios externos precisam entrar lá.

## 11. Mapa de tarefas comuns

| Tarefa                                  | Arquivos                                                                                                                                                                                                                                                                                                |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nova regra de negócio / campo em tarefa | nova migration em `supabase/migrations/` (+ `_task_json`, `_task_snapshot`, undo se aplicável) → `packages/db/src/tasks.ts` (tipo `Task`, schema zod, `CHANGE_COLUMNS`, args `p_*`) → `apps/web/src/lib/api.ts` → teste em `packages/db/src/*.test.ts`; fixture `task()` em `apps/web/src/App.test.tsx` |
| Nova função RPC                         | migration (+revoke/grant) → `DB_FUNCTIONS` em `packages/db/src/client.ts` → serviço em `packages/db/src/*.ts` → export em `packages/db/src/index.ts`                                                                                                                                                    |
| Novo endpoint `/api`                    | `routes` em `apps/worker/src/api.ts` (+ código em `STATUS_BY_ERROR` se erro novo) → método em `apps/web/src/lib/api.ts` → teste em `apps/worker/src/api.test.ts`                                                                                                                                        |
| Nova página do painel                   | `apps/web/src/pages/XPage.tsx` → `Routes()` e nav em `apps/web/src/App.tsx` → rótulo em `panelText` (`packages/persona/src/panel.ts`)                                                                                                                                                                   |
| Formulário de tarefa/compromisso        | `apps/web/src/components/TaskForm.tsx`; presets de aviso em `apps/web/src/lib/modules.ts`                                                                                                                                                                                                               |
| Calendário / Agenda / Detalhes          | `apps/web/src/pages/CalendarPage.tsx`, `AgendaPage.tsx`, `TaskDetailsPage.tsx`; modais em `components/Modal.tsx`                                                                                                                                                                                        |
| Nova frase/comando do bot               | `packages/assistant/src/rules.ts` (+ `intents.ts` se intent nova, `engine.ts` dispatch, `model.ts` se IA deve gerar) → testes `rules.test.ts`/`engine.test.ts`                                                                                                                                          |
| Texto do bot/painel/lembrete            | `packages/persona/src/{panel,results,reminders,card}.ts`, `packages/assistant/src/{replies,training}.ts`; sempre versão neutra (`off`)                                                                                                                                                                  |
| Lembretes (quando/quem)                 | SQL `_reminder_candidates*`/`claim_reminders` (migration nova) → `packages/db/src/reminders.ts` → `apps/worker/src/reminders.ts`                                                                                                                                                                        |
| Webhook / comandos Telegram             | `apps/worker/src/telegram.ts`; menu de comandos em `scripts/telegram-webhook.mjs`                                                                                                                                                                                                                       |
| Preferências do membro                  | `update_member_preferences` (SQL) → `packages/db/src/members.ts` (`preferencesSchema`) → `apps/web/src/pages/PreferencesPage.tsx`                                                                                                                                                                       |
| Ajustes da casa                         | `update_household_settings` (SQL) → `packages/db/src/members.ts` (`householdSettingsSchema`) → `PATCH /api/households/settings` → `apps/web/src/pages/PreferencesPage.tsx`                                                                                                                              |
| Fotos                                   | `apps/worker/src/api.ts` (`uploadPhoto`), `storage.ts`, `packages/db/src/photos.ts`, `apps/web/src/components/PhotoSection.tsx`, `lib/image.ts`                                                                                                                                                         |
| Datas/fuso                              | `packages/shared/src/time.ts`; parsing de datas em linguagem natural: `packages/assistant/src/dates.ts`                                                                                                                                                                                                 |

## 12. Regras para a IA

Sempre:

- Trabalhar em branch `feat/|fix/|docs/|chore/<desc>` a partir do `main`; nunca commitar no `main`.
- **Um PR e um deploy por vez:** nunca acumular PRs abertas. Antes de iniciar uma nova tarefa/branch, verificar se há PR aberta (`gh pr list --state open`); concluir merge e deploy (quando aplicável) da PR atual antes de abrir a próxima.
- Toda alteração, modificação ou correção termina em commit, push e PR, sem esperar pedido (o PR descreve a mudança e a validação). Isso não inclui merge nem deploy (ver "Nunca").
- Rodar `npm run check` antes de concluir (ou ao menos testes do pacote afetado + typecheck).
- Commits `tipo(escopo): descricao` em pt-BR **sem acentos**.
- Mudança de esquema = migration nova com timestamp maior que o último (`YYYYMMDDHHMMSS_nome.sql`).
- Isolar por casa (`household_id`) e decidir o módulo em qualquer código que leia `tasks`.
- Exigir idempotency key em toda escrita nova.
- Manter versão neutra de todo texto de persona; tratar assuntos sensíveis (`isSensitive`).
- Ao concluir item do `BACKLOG.md`, movê-lo para `docs/concluidos.md` na mesma PR; atualizar `docs/architecture.md` e este arquivo se aplicável.
- Avisar se a mudança exige aplicar migration no Supabase real ou re-registrar o webhook.

Nunca:

- Fazer merge, deploy (`npm run deploy`), `wrangler secret put` ou aplicar migration em produção sem aprovação explícita do dono do projeto (a pessoa que está pedindo a tarefa); em caso de dúvida, perguntar.
- Ler, imprimir ou commitar `apps/worker/.dev.vars`, `apps/web/.env.local`, `backups/`, `.wrangler/`.
- Editar `apps/worker/worker-configuration.d.ts` (gerado) ou migrations já aplicadas.
- Confiar em `household_id`/autor vindos do navegador ou Telegram.
- Colocar IA no caminho crítico (lembretes, confirmações, persona) ou usar `parse_mode` com texto de usuário.
- Adicionar recurso pago ou dependência nova sem aprovação.
- Logar conteúdo de tarefas, tokens ou chaves.
