# BACKLOG — Camarada Ho Chi Miau

**Última atualização:** 7 de dezembro de 2026

## 📋 Como Usar Este Backlog

**Categorias:** `[BUG]` · `[BACKEND]` · `[IA]` · `[FEAT]` · `[UX]` · `[SEC]` · `[OBS]` · `[TEST]` · `[DOC]`

**Prioridades:**
- 🔴 **CRÍTICO** — Bloqueia funcionalidade essencial ou representa risco alto
- 🟠 **ALTO** — Impacto significativo na experiência ou confiabilidade
- 🟡 **MÉDIO** — Melhoria importante mas não urgente
- 🟢 **BAIXO** — Melhoria incremental ou otimização

**Regra:** Faça agora só se bloqueia o que estou construindo, ou se leva ~15 min no código em que já estou mexendo. O resto fica aqui.

**Revisão:** 1x por semana. Apague o que não faz mais sentido.

**Branches:** Cada item vira uma branch própria (`feat/`, `fix/`, `docs/`, `chore/`) quando sair do backlog; nenhuma mudança vai direto no `main`.

**Conclusão:** Ao concluir, o item sai daqui e vai para [docs/concluidos.md](docs/concluidos.md), na mesma PR.

---

## 🔥 CRÍTICO (Fazer Primeiro)

### Segurança & Privacidade

- [ ] 🔴 **[SEC] Minimizar dados pessoais enviados ao Gemini Free** (SEC-01)
  - **Problema:** Google pode usar conteúdo enviado ao Gemini Free; compromissos da Agenda vão para servidores do Google
  - **Solução:** Adicionar campo `privacy_level` em tarefas; substituir títulos sensíveis por `[compromisso]` nos prompts; configurar para nunca enviar items `personal` ao Gemini (usar só Groq/Workers AI com ZDR)
  - **Esforço:** M (1 dia)
  - **Arquivos:** `packages/assistant/src/model.ts`, `packages/db/src/tasks.ts`

- [ ] 🔴 **[SEC] Corrigir vazamento de contadores de items pessoais** (SEC-02)
  - **Problema:** `task_counts()` não filtra `module = 'personal'`; usuário pode deduzir existência de compromisso alheio pela contagem
  - **Solução:** `task_counts()` deve agregar **somente `module = 'home'`**; adicionar `and t.module = 'home'` nas CTEs
  - **Esforço:** P (<2h)
  - **Arquivos:** `supabase/migrations/20261130150000_task_counts.sql`

### Confiabilidade

- [ ] 🔴 **[BUG] Implementar `task_events.seq` corretamente** (REL-04)
  - **Problema:** Campo `seq` existe mas não é usado; undo usa `max(id)` em vez de `max(seq)`; ordem ambígua em eventos com mesmo timestamp
  - **Solução:** Criar migration com `seq BIGSERIAL NOT NULL UNIQUE PER TASK`; alterar `undo_last_action` para usar `max(seq)`
  - **Esforço:** M (1 dia)
  - **Arquivos:** `supabase/migrations/`, `supabase/migrations/20261207100000_task_batches.sql`

- [ ] 🔴 **[BUG] Tornar o backup restaurável e detectar cópias incompletas**
  - **Problema:** Roteiro atual não trata `task_events.seq` (`GENERATED ALWAYS AS IDENTITY`); script termina com sucesso mesmo se fotos falharem
  - **Solução:** Aceite restauração com tarefas recorrentes, histórico e fotos em ambiente descartável; preservar ordem dos eventos; sinalizar cópia parcial; documentar exclusões intencionais
  - **Esforço:** M (1 dia)
  - **Arquivos:** `scripts/backup.mjs`, `docs/operacao.md`

- [ ] 🔴 **[BUG] Fazer os botões "Desfazer" reverterem a ação a que se referem**
  - **Problema:** Botões chamam `undo_last_action` que desfaz a última ação, não a ação do botão
  - **Solução:** Se botão se refere à tarefa A e pessoa altera B depois, clicar em "Desfazer" nunca altera B; reverter ação original se válida ou explicar conflito
  - **Esforço:** M (1 dia)
  - **Arquivos:** `apps/web/src/App.tsx`, `packages/assistant/src/engine.ts`, `supabase/migrations/20261207100000_task_batches.sql`

### Funcionalidades Essenciais

- [ ] 🔴 **[UX] Ajustes da casa (quiet_start, quiet_end) só por SQL** (UX-01)
  - **Problema:** Nenhuma rota `/api/households/:id` para editar; usuário não técnico não consegue mudar horário de silêncio
  - **Solução:** Criar função SQL `update_household_settings()`; rota `PATCH /api/households/settings`; tela "Ajustes da casa" no painel
  - **Esforço:** M (1 dia)
  - **Arquivos:** `supabase/migrations/`, `apps/worker/src/api.ts`, `apps/web/src/pages/PreferencesPage.tsx`

---

## 🟠 ALTA PRIORIDADE (Próximos Importantes)

### Observabilidade & Monitoramento

- [ ] 🟠 **[OBS] Monitor de saúde minimalista** (Oportunidade #1)
  - **Problema:** Sem alertas, não há como saber se lembretes param de funcionar
  - **Solução:** Expandir rota `/api/health`; mensagem do bot em falhas repetidas; alerta se nenhum lembrete em 24h
  - **Esforço:** P
  - **Arquivos:** `apps/worker/src/api.ts`, `apps/worker/src/reminders.ts`

- [ ] 🟠 **[OBS] Alerta de lembrete ausente** (Oportunidade #3)
  - **Problema:** Household inativo >1 dia não gera alerta
  - **Solução:** Notificação ao dono via Telegram quando household sem atividade
  - **Esforço:** P
  - **Arquivos:** `apps/worker/src/reminders.ts`

### Performance

- [ ] 🟠 **[BACKEND] Medir CPU de 10 ms em produção** (PERF-01)
  - **Problema:** Limite de 10 ms não medido; parser pt-BR, Zod e JWKS podem estourar limite
  - **Solução:** Medição local com `wrangler dev`; métricas do Cloudflare dashboard; alertas se p95 > 7ms
  - **Esforço:** P (medição) + M (otimizações se necessário)
  - **Arquivos:** `packages/assistant/src/rules.ts`, `apps/worker/src/api.ts`

### Testes

- [ ] 🟠 **[TEST] Teste de restauração do backup** (Oportunidade #2)
  - **Problema:** Nenhuma validação de que recuperação funciona
  - **Solução:** Validar uma única vez que a recuperação funciona
  - **Esforço:** M
  - **Arquivos:** `scripts/backup.mjs`

- [ ] 🟠 **[TEST] Isolamento da Agenda não testado end-to-end na API** (TEST-01)
  - **Problema:** Sem testes de que Alice não vê items pessoais de Bob via API
  - **Solução:** Adicionar `api-modules.test.ts` com cenários de vazamento
  - **Esforço:** M (1 dia)
  - **Arquivos:** `apps/worker/src/api.test.ts`

### Confiabilidade

- [ ] 🟠 **[BACKEND] Repetir ações do painel sem duplicar alterações**
  - **Problema:** Formulários geram outra chave a cada tentativa
  - **Solução:** Ao perder resposta, oferecer reenvio com mesma chave sem duplicar
  - **Esforço:** M
  - **Arquivos:** `apps/web/src/App.tsx`, `apps/web/src/lib/api.ts`

- [ ] 🟠 **[BACKEND] Fazer a fila de lembretes respeitar a tentativa atual e os limites do Telegram**
  - **Problema:** Término identifica envio só pelo ID; não respeita `retry_after` do Telegram
  - **Solução:** Tentativa com reserva expirada não pode sobrescrever a mais recente; respeitar `retry_after` em 429
  - **Esforço:** M
  - **Arquivos:** `apps/worker/src/reminders.ts`, `supabase/migrations/20261123100000_reminders.sql`

---

## 🟡 MÉDIA PRIORIDADE (Melhorias Importantes)

### UX & Funcionalidades

- [ ] 🟡 **[UX] Busca, filtros e paginação na lista de tarefas**
  - **Solução:** Adicionar busca por texto (com e sem acentos), filtros por cômodo/categoria, ordenação por prazo/prioridade
  - **Esforço:** M
  - **Arquivos:** `apps/web/src/pages/TasksPage.tsx`, `supabase/migrations/20261026120100_task_functions.sql`

- [ ] 🟡 **[FEAT] Configurar e editar séries recorrentes no painel**
  - **Solução:** Exibir regra nos detalhes; distinguir "só esta ocorrência" de "esta e as próximas"
  - **Esforço:** M
  - **Arquivos:** `apps/web/src/pages/TaskDetailsPage.tsx`, `apps/web/src/components/TaskForm.tsx`

- [ ] 🟡 **[FEAT] Envio automático dos resumos diário e semanal pelo Telegram**
  - **Solução:** Permitir adesão e horário por pessoa; respeitar fuso e silêncio
  - **Esforço:** M
  - **Arquivos:** `packages/assistant/src/rules.ts`, `apps/worker/src/reminders.ts`

- [ ] 🟡 **[FEAT] Agenda do dia enviada de manhã cedo pelo Telegram**
  - **Solução:** Todo dia, enviar items pendentes da Agenda pessoal do dia; horário configurável por pessoa
  - **Esforço:** M
  - **Arquivos:** `packages/assistant/src/agenda-card.ts`, `apps/worker/src/reminders.ts`

- [ ] 🟡 **[UX] Tela de "Primeiros passos" com tutorial integrado** (UX-02)
  - **Problema:** Curva de aprendizado íngreme para novos usuários
  - **Solução:** Modal detecta `tutorial_step = 0`; ensina criar/consultar/concluir; botão "Pular tutorial"
  - **Esforço:** M (1 dia)
  - **Arquivos:** `apps/web/src/pages/GetStartedPage.tsx`, `apps/worker/src/api.ts`

### Backend & Arquitetura

- [ ] 🟡 **[BACKEND] Adicionar paginação em `/api/tasks`** (PERF-02)
  - **Problema:** Response sem limit pode crescer com 1000+ tarefas
  - **Solução:** Adicionar `limit` e `offset` (default limit=100); scroll infinito no painel
  - **Esforço:** M
  - **Arquivos:** `apps/worker/src/api.ts`, `packages/db/src/tasks.ts`

- [ ] 🟡 **[BACKEND] Limpar fotos órfãs e dados transitórios vencidos**
  - **Solução:** Cron diário para limpar em lotes; começar em modo simulação; definir prazo de retenção
  - **Esforço:** M
  - **Arquivos:** `apps/worker/src/reminders.ts`

- [ ] 🟡 **[BACKEND] Tipos compartilhados entre Worker e Painel** (ARQ-04)
  - **Problema:** Nenhum `packages/shared/api-types.ts`; Worker pode quebrar painel sem erro de compilação
  - **Solução:** Criar `packages/shared/src/api.ts` com tipos Request/Response
  - **Esforço:** M (1 dia)
  - **Arquivos:** Nova package `packages/shared/`

### Testes

- [ ] 🟡 **[TEST] CI com migrations em PGlite** (Oportunidade #5)
  - **Solução:** Detectar quebras de esquema antes do deploy
  - **Esforço:** M
  - **Arquivos:** `.github/workflows/ci.yml`

- [ ] 🟡 **[TEST] Cobertura de código** (TEST-05)
  - **Problema:** Cobertura não medida
  - **Solução:** Adicionar script `test:coverage`; `vitest.config.ts` com provider v8; meta >80% em db e assistant
  - **Esforço:** P (<1h)
  - **Arquivos:** `package.json`, `vitest.config.ts`

- [ ] 🟡 **[TEST] Testes de acessibilidade (WCAG AA)** (TEST-04)
  - **Problema:** Sem testes de contraste, navegação por teclado, ARIA, screen reader
  - **Solução:** Testes manuais com NVDA/JAWS; adicionar `@axe-core/playwright` em CI
  - **Esforço:** M
  - **Arquivos:** Nova pasta `tests/e2e/`

- [ ] 🟡 **[TEST] Cobrir fluxos principais com teste de navegador na CI**
  - **Solução:** Login → criação → conclusão → desfazer; conversa com rascunho; resposta perdida → reenvio
  - **Esforço:** M
  - **Arquivos:** `.github/workflows/ci.yml`, `apps/web/src/App.test.tsx`

---

## 🟢 BAIXA PRIORIDADE (Otimizações & Ideias)

### Performance & Otimizações

- [ ] 🟢 **[BACKEND] Reduzir lote de lembretes para evitar overlap** (PERF-03)
  - **Problema:** 20 lembretes podem levar >5 min com retry; dois Crons sobrepostos
  - **Solução:** `BATCH = 10` ou paralelizar envios em blocos de 5
  - **Esforço:** P (reduzir) ou M (paralelizar)
  - **Arquivos:** `apps/worker/src/reminders.ts`

- [ ] 🟢 **[TEST] Testes de regressão para limites de CPU** (TEST-02)
  - **Solução:** Criar `perf.test.ts` com `vitest.bench()`; CI falha se >5ms
  - **Esforço:** M (1 dia)
  - **Arquivos:** Nova pasta `tests/bench/`

### Código & Arquitetura

- [ ] 🟢 **[BACKEND] Refatorar funções SQL gigantes** (ARQ-01)
  - **Problema:** `_reminder_candidates()` (63 linhas), `undo_last_action()` (115 linhas) difíceis de testar
  - **Solução:** Quebrar em funções menores testáveis isoladamente
  - **Esforço:** G (>2 dias)
  - **Arquivos:** `supabase/migrations/20261123100000_reminders.sql`, `supabase/migrations/20261207100000_task_batches.sql`

- [ ] 🟢 **[BACKEND] Abstrair TelegramPort para MessagingPort** (ARQ-03)
  - **Problema:** TelegramPort não abstrai totalmente a API; trocar por WhatsApp exigiria reescrever
  - **Solução:** Interface genérica `MessagingPort`; `handleWebhook()` genérico
  - **Esforço:** G (>2 dias)
  - **Arquivos:** `apps/worker/src/telegram.ts`

### IA & Parser

- [ ] 🟢 **[IA] Parser pt-BR com fuzzy matching para erros de digitação** (TEST-03)
  - **Problema:** "amanh" (sem ã) não reconhecido
  - **Solução:** `fuzzyMatch()` com Levenshtein ≤2; expandir regexes para variações
  - **Esforço:** M
  - **Arquivos:** `packages/assistant/src/dates.ts`

- [ ] 🟢 **[IA] Sugerir responsável e prazo** — com base no histórico (quem costuma fazer, de quanto em quanto tempo), sempre como sugestão confirmável

### Funcionalidades Telegram

- [ ] 🟢 **[FEAT] Avisar a outra pessoa pelo Telegram** — quando tarefa for atribuída a ela, ou quando tarefa coletiva for concluída

- [ ] 🟢 **[FEAT] Criar tarefa recorrente pela conversa** — "toda segunda lavar o banheiro", "todo dia 5 pagar a internet"

- [ ] 🟢 **[FEAT] Fotos pelo Telegram** — anexar foto a tarefa direto na conversa; hoje só pelo painel

- [ ] 🟢 **[IA] Mensagens de voz** — transcrever áudio (avaliar Whisper da Groq) e tratar como texto; verificar cota gratuita

- [ ] 🟢 **[FEAT] Grupo do casal no Telegram** — bot no grupo respondendo a menções e comandos, além do chat privado

### Funcionalidades Painel

- [ ] 🟢 **[UX] Manter a conversa ao trocar de aba** — rascunho e lote pendentes já ficam no servidor; manter mensagens na sessão
  - **Arquivos:** `apps/web/src/pages/ChatPage.tsx`

- [ ] 🟢 **[UX] Modo escuro** — seguir preferência do sistema (`prefers-color-scheme`)

- [ ] 🟢 **[UX] Oferecer visão de agenda no celular** — permitir ler títulos completos em lista por dia; navegar com teclado
  - **Arquivos:** `apps/web/src/pages/CalendarPage.tsx`

- [ ] 🟢 **[UX] Recuperar fotos com link expirado sem recarregar a página** — renovar link ao tentar novamente; mostrar estado de erro com ação acessível
  - **Arquivos:** `apps/web/src/components/PhotoSection.tsx`

- [ ] 🟢 **[FEAT] Histórico de lembretes enviados** — em Preferências ou na tarefa: o que saiu, quando, e falhas; dados já em `reminder_deliveries`
  - **Arquivos:** `apps/web/src/pages/PreferencesPage.tsx`

- [ ] 🟢 **[FEAT] Painel de administração para o dono da casa** — página restrita ao papel `owner` para alterar fuso, horário de silêncio, lembrete de atraso, e gerenciar pessoas
  - **Arquivos:** `apps/web/src/pages/`, `apps/worker/src/api.ts`

- [ ] 🟢 **[FEAT] Exportar dados pelo painel** — botão de download (JSON/CSV) do backup, sem precisar rodar script

- [ ] 🟢 **[UX] Painel instalável no celular (PWA)** — manifest, ícone do mascote e favicon; abre em tela cheia como app

### Funcionalidades Tarefas

- [ ] 🟢 **[FEAT] Balanço justo do coletivo** — esforço e tarefas concluídas por pessoa na semana/mês, com tom da persona

- [ ] 🟢 **[FEAT] Checklist dentro da tarefa** — subitens (ex.: "Faxina: banheiro, cozinha, quartos") marcados um a um

- [ ] 🟢 **[FEAT] Atalhos para tarefas frequentes** — modelos com responsável, esforço e cômodo prontos

- [ ] 🟢 **[FEAT] Lista de compras** — items rápidos, marcar como comprado, pelo bot e pelo painel

- [ ] 🟢 **[FEAT] Calendário no Google/Apple (feed iCal)** — link privado e assinado com as tarefas com prazo

---

## 📊 Resumo de Auditoria Técnica (7/12/2026)

**Nota Geral:** 7.5/10

**Sistema:** Bem arquitetado com forte isolamento de dados, idempotência correta e recuperação de falhas robusta. Código TypeScript limpo com validação defensiva. MVP está 85% pronto para uso.

### Top 5 Riscos Identificados

1. ✅ **Ausência de observabilidade ativa** → Ver itens `[OBS]` acima
2. ✅ **Isolamento da Agenda não testado** → Ver item `TEST-01`
3. ✅ **Backup manual sem teste de restauração** → Ver item crítico de backup
4. ✅ **Dados pessoais enviados ao Gemini Free** → Ver item `SEC-01`
5. ✅ **CPU de 10 ms não medido** → Ver item `PERF-01`

### Decisões Aceitas (Riscos Baixos)

- **SEC-03:** Código Telegram de 12 hex é aceitável para 2 pessoas (rate limit do Cloudflare mitiga)
- **SEC-04:** Validação de chat_id já existe via `get_member_context_by_telegram` (correto)
- **SEC-05:** Rate limiting explícito não necessário para 2 pessoas (Cloudflare já protege)
- **REL-01:** Falha em `finish_reminder` permite reenvio (by design, aceitável com 99.9% uptime)
- **REL-03:** Lembretes de 24h omitidos se do prazo sair antes (by design, correto)
- **PERF-04:** Supabase Free pausar após 7 dias (Cron mitiga; aceitar risco para 2 pessoas ativas)
- **PERF-05:** AI chain pode levar até 46s (by design; na prática <5s em 95% dos casos)

### Referências

- 📄 [Auditoria Técnica Completa](docs/analise e melhorias/auditoria-tecnica-consolidada.md)
- 📄 [Arquitetura](docs/architecture.md)
- 📄 [Itens Concluídos](docs/concluidos.md)
- 📄 [Operação](docs/operacao.md)

---