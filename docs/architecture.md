# Arquitetura e decisões

Registro das decisões da Fase 0 (aprovadas em 26/10/2026). Fatos marcados **[C]** foram
confirmados na documentação oficial em 26/10/2026; **[H]** são hipóteses a validar com teste real.
Planos e preços mudam: reconfira antes de cada publicação.

## Decisões

| #   | Decisão                                                                                                                                                                                                                                                                                                                             | Motivo                                                                                                                                                                                                                                                                                                                                                                                       |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Canal de conversa: **bot do Telegram** (grupo do casal e/ou chats individuais)                                                                                                                                                                                                                                                      | Grupo de WhatsApp oficial inviável para pessoa física; lembretes no WhatsApp são pagos                                                                                                                                                                                                                                                                                                       |
| D2  | Backend, webhooks, cron e hospedagem do painel: **Cloudflare Workers** (plano gratuito)                                                                                                                                                                                                                                             | Sem servidor próprio; painel como assets estáticos no mesmo domínio (sem CORS)                                                                                                                                                                                                                                                                                                               |
| D3  | Banco, autenticação e fotos: **Supabase** (plano gratuito)                                                                                                                                                                                                                                                                          | Postgres com transações e RLS, Auth e Storage privado sem cartão                                                                                                                                                                                                                                                                                                                             |
| D4  | IA: regras primeiro; **Groq gratuito** (`openai/gpt-oss-120b`, `qwen/qwen3.8-27b`, `openai/gpt-oss-20b`, até 12 s) → **Gemini gratuito** (`gemini-3.5-flash-lite`, `gemma-4-26b-a4b-it`, `gemini-3.1-flash-lite` com `thinking_level: minimal`, até 22 s) → **Workers AI** (`@cf/google/gemma-4-26b-a4b-it`, 12 s), todos opcionais | Reduz indisponibilidade (503) e latência combinando filas independentes no plano grátis (R$ 0, sem cartão). Groq não treina em prompts da API e permite ZDR no console; no plano gratuito do Gemini o Google **pode usar e ler o conteúdo** [C]; Workers AI tem ZDR. Telegram mostra "digitando…". Só vai à IA o que as regras não entendem, mais os nomes da casa; `store: false` no Gemini |
| D5  | Persona e Modo Aprendiz 100% por catálogo e regras                                                                                                                                                                                                                                                                                  | Não gasta cota de IA e funciona com a IA fora do ar                                                                                                                                                                                                                                                                                                                                          |
| D6  | Adaptador de mensageria isolado                                                                                                                                                                                                                                                                                                     | Permite adicionar WhatsApp no futuro sem reescrever regras                                                                                                                                                                                                                                                                                                                                   |
| D7  | Sem custos: nenhum recurso que exija cartão (ex.: R2, Workers Paid, Supabase Pro)                                                                                                                                                                                                                                                   | Condição de aprovação do usuário                                                                                                                                                                                                                                                                                                                                                             |
| D8  | Casa e Secretário pessoal são **módulos lógicos** (`tasks.module`), não apps separados                                                                                                                                                                                                                                              | Reaproveita Worker, bot, Auth, banco e lembretes; o isolamento fica nas funções SQL                                                                                                                                                                                                                                                                                                          |
| D9  | Mensagens do bot em **cartão de texto puro** com divisórias horizontais, sem `parse_mode` nem barra vertical (`│`)                                                                                                                                                                                                                  | O título é dado de usuário; divisórias horizontais separam as áreas sem quebrar linhas longas tortas no celular                                                                                                                                                                                                                                                                              |

## Fluxo

```text
Telegram ──webhook (secret_token)──> Worker ──> regras pt-BR ──(se preciso)──> Groq ──> Gemini ──> Workers AI
Painel (assets do Worker) ─────────> Worker ──> Supabase (Postgres + Auth + Storage privado)
Cron Trigger ──────────────────────> Worker ──> lembretes deduplicados ──> Telegram
Resultado estruturado {ok, event, dados} ──> packages/persona ──> texto final
```

## Limites gratuitos relevantes

| Serviço            | Limite [C]                                                                                                                        | Risco                                                                            |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Cloudflare Workers | 100 mil req/dia; **10 ms de CPU por execução**; 5 Cron Triggers por conta                                                         | Exceder retorna erro (não cobra). CPU baixa exige código enxuto                  |
| Groq API (free)    | 30 req/min, 1.000 req/dia e 200k tokens/dia por modelo (`gpt-oss-120b`, `qwen3.8-27b`, `gpt-oss-20b`), sem cartão (docs, 12/2026) | 429/503/tempo → próximo modelo → Gemini → Workers AI; não treina nos prompts     |
| Gemini API (free)  | 3.5 e 3.1 Flash Lite: 15/min e 500/dia cada; Gemma 4 26B: cota gratuita folgada (docs/dashboard, 12/2026)                         | 429/503/tempo → próximo modelo → Workers AI; conteúdo pode ser usado pelo Google |
| Workers AI         | 10.000 neurons/dia (`@cf/google/gemma-4-26b-a4b-it`, Zero Data Retention)                                                         | Ao esgotar, erro → fallback por regras                                           |
| Supabase           | 500 MB banco; 1 GB arquivos; 5 GB tráfego; 2 projetos                                                                             | **Pausa após 7 dias de pouca atividade**; **sem backup automático**              |
| Telegram Bot API   | Gratuito; download de arquivos até 20 MB                                                                                          | Privacy mode em grupos: bot só vê comandos, menções e respostas                  |

Mitigações planejadas:

- Pausa do Supabase: o Cron consulta o banco várias vezes ao dia [H: deve bastar].
- Backup: exportação semanal própria (Fase 9), além de exportação manual documentada.
- CPU de 10 ms: medir no `wrangler dev` e nos logs; evitar trabalho pesado no Worker.

## Modelo de dados e regras (Fase 2)

Migrations em `supabase/migrations/`; testes rodam as mesmas migrations num Postgres local
(PGlite, sem Docker). Toda alteração passa por funções SQL transacionais chamadas pelo Worker via
RPC com a service role. O Postgres de testes é o 18; o código evita recursos exclusivos de versões
novas para continuar compatível com o Supabase.

- **Isolamento por casa:** toda função recebe `household_id`; chaves estrangeiras compostas impedem
  ligar tarefa a pessoa ou regra de outra casa. RLS ligado em todas as tabelas, sem políticas
  (nega tudo a clientes). Funções revogadas de `anon`/`authenticated`.
- **Membros:** `telegram_user_id` substitui o `whatsapp_number` do plano (decisão D1).
- **Idempotência:** cada comando aceita `idempotency_key` no formato `provider:id`
  (ex.: `telegram:<chat>:<message_id>`). A chave fica em `processed_messages` com o resultado;
  repetir a mesma chave devolve o mesmo resultado com `replayed: true`, sem reprocessar.
  Concluir algo já concluído também é inofensivo (`task_already_completed`).
- **Atraso:** nunca é gravado; é calculado (`is_overdue`) quando `due_at < agora` e a tarefa está
  aberta.
- **Tarefas de treino:** `is_tutorial = true` ficam fora das consultas por padrão. Só quem está
  em treino as vê, e só as próprias. Terminar o treino as apaga; `cleanup_tutorial_tasks()` apaga
  as de mais de 24 h.
- **Erros:** autorização e entrada inválida geram exceção (nada é gravado). Resultados de negócio
  voltam como `{ok: false, error}` (ex.: `task_not_found`, `task_cancelled`, `undo_conflict`).

### Recorrência

- A regra guarda frequência (`daily`, `weekly`, `monthly`), intervalo (1 a 12), dias da semana,
  dia do mês, hora local e data de início. Cada ocorrência é uma tarefa própria, então o histórico
  das anteriores nunca se perde.
- Ao **concluir** ou **cancelar** uma ocorrência, nasce a próxima: a primeira data da regra
  posterior ao prazo da atual **e** ao momento presente. Ocorrências atrasadas não geram um
  acúmulo de cópias perdidas; a série continua a partir de agora.
- Mensal no dia 29–31 usa o último dia do mês quando ele não existe (ex.: 31 → 28/02).
- O horário é calculado no fuso da casa, inclusive com horário de verão (testado com Lisboa).
  Horários locais inexistentes na troca de horário são ajustados pelo Postgres.
- Índice único `(regra, prazo)` e bloqueio da regra garantem que retries não dupliquem ocorrências.
- Cancelar com `stop_recurrence` encerra a série.

### Módulos Casa e Pessoal

**Decisão D8 (30/11/2026).** A casa (tarefas compartilhadas) e a Agenda pessoal (compromissos e
lembretes de uma pessoa) vivem no mesmo projeto, banco, Worker, bot e painel, separados pela
coluna `tasks.module`. Detalhes dos dois módulos:

|                 | Casa (`home`)                             | Agenda (`personal`)                  |
| --------------- | ----------------------------------------- | ------------------------------------ |
| Quem vê         | Toda a casa                               | Só o dono (`owner_member_id`)        |
| Responsável     | Pessoa ou coletiva                        | Nunca tem                            |
| Campos próprios | Cômodo, categoria, esforço                | Local, "levar/preparar", observações |
| Lembretes       | Responsável ou todas as pessoas           | Só o dono; texto de secretário       |
| Onde aparece    | `/tarefas`, resumo, `/pendentes`, `/hoje` | `/agenda`, `/agenda` no bot          |
| Calendário      | Sim (borda dourada)                       | Sim (borda azul, 📅), com filtro     |

- **Alternativa descartada:** apps e tabelas separados. Duplicaria bot, Worker, autenticação,
  idempotência, lembretes e desfazer, para duas pessoas que usam os dois módulos juntas.
- **Modelo de privacidade:** a RLS nega tudo a clientes e o Worker usa a service role, então a
  privacidade **não** vem do banco por usuário: vem das funções SQL, que sempre filtram
  `module = 'home' or owner_member_id = <quem age>`. O Worker nunca confia em dados do navegador
  para decidir o dono.
- **Regra para código novo:** qualquer função, consulta ou rota que leia `tasks` precisa decidir o
  módulo (o padrão é só a casa) e, para a Agenda, exigir a pessoa que consulta. Itens de outra
  pessoa devem se comportar como inexistentes (`task_not_found`), sem revelar que existem.
- **Como é testado:** `packages/db/src/modules.test.ts` (isolamento entre pessoas em consultas,
  comandos, fotos, recorrência, desfazer e lembretes), `apps/worker/src/api.test.ts` (rotas) e
  `packages/assistant/src/engine.test.ts` (bot: por nome, por número e por pergunta de módulo).
- **Bot:** regras primeiro. "me lembra de…", "agendar…" e "… na minha agenda" criam item pessoal;
  "nova tarefa:" cria na casa; assunto com cara de compromisso sem módulo dito pergunta "Agenda ou
  casa?" antes de gravar. O resumo, `/pendentes` e `/hoje` nunca incluem a Agenda, e `/agenda`
  só lista os itens de quem pergunta.
- **Mensagens (D9):** o bot responde com cartões (`📋 TAREFA`, `📅 COMPROMISSO`,
  `⏰ LEMBRETE`); ver [persona.md](persona.md).
- **Migrations do épico:** `20261130100000_task_modules`, `20261130110000_remind_before`,
  `20261130130000_appointment_fields` e `20261130140000_reminder_details`.

Regras de dados:

- `tasks.module` é `home` (tarefa da casa, comportamento original) ou `personal` (item privado
  de uma pessoa, com `owner_member_id`). Tarefas existentes viraram `home` na migração.
- Itens pessoais têm ainda `location` (local) e `preparation` ("levar/preparar"); as observações
  usam `description`. Itens da casa recusam esses campos (`invalid_input`, e check no banco).
- Itens pessoais nunca têm responsável nem são de treino (checks no banco). A recorrência herda
  módulo e dono.
- O isolamento é feito nas funções SQL, já que a RLS nega tudo e o Worker usa a service role:
  criar, concluir, reabrir, cancelar, editar e anexar/remover fotos de um item pessoal de outra
  pessoa devolvem `task_not_found` (`photo_not_found` para fotos), sem revelar que o item existe.
- `list_tasks` devolve só `home` por padrão (resumos e contadores da casa não incluem itens
  pessoais). Os totais do resumo (painel e bot) vêm de `task_counts()`, que agrega no banco só
  tarefas da casa (sem treino) com as janelas no fuso da casa, em vez de contar listas limitadas. `p_module = 'personal'` exige `p_viewer_member_id` e lista só os itens dele.
  `get_task` oculta itens pessoais sem `p_viewer_member_id` igual ao dono.
- Lembretes de item pessoal vão só ao dono; o job traz `task.module` e `shared` só vale para
  tarefa coletiva da casa.
- O "desfazer" continua sendo por pessoa; como só o dono age no item pessoal, ele nunca desfaz
  ações de outra pessoa.

### Desfazer

- Reverte a última ação da própria pessoa (criar, editar, concluir, reabrir, cancelar) em até
  15 minutos (configurável até 60). Pode ser repetido para voltar várias ações.
- É um evento compensatório `undone` no histórico; nada é apagado. Desfazer uma criação cancela a
  tarefa (e encerra a série, se recorrente).
- Se outra pessoa alterou a mesma tarefa depois, o resultado é `undo_conflict` (nada muda).
  "Depois" usa a sequência `task_events.seq`, não o horário: carimbos de tempo podem empatar.
- Desfazer uma conclusão recorrente cancela a próxima ocorrência gerada, se ninguém mexeu nela.
- Lote (vários itens pedidos numa mesma mensagem): `create_tasks` grava tudo numa transação e marca
  os eventos `created` com o mesmo `task_events.batch_id`. Se a última ação da pessoa foi um lote,
  `undo_last_action` cancela todos os itens de uma vez; se outra pessoa mexeu em algum depois, nada
  é desfeito (`undo_conflict`). A ação isolada continua em `_undo_single_action`, chamada pela
  `undo_last_action` (migration `20261207100000_task_batches.sql`).

### Vários itens numa mensagem (conversa)

- `looksCompound` (`packages/assistant/src/rules.ts`) detecta mensagem com mais de uma linha (fora
  um cabeçalho terminado em ":"), ou com dois horários ou dois dias (antecedências de aviso e
  intervalos "das 9h às 10h" não contam). Nesse caso o motor vai direto à IA, mesmo que as regras
  tenham entendido "me lembra de…" como um item só.
- A IA devolve `items[]` (máx. 10; excedentes ficam de fora com aviso). Cada item passa pelas mesmas
  regras de data (`parseWhen`, sem prazo inventado) e vira um `create_task` validado. O prefixo
  "me lembra de" manda para a Agenda os itens sem módulo.
- O lote fica em `assistant_state` (`pending.kind = 'batch'`): o bot pergunta o que falta item a
  item ("Item 2 de 3: …", inclusive Agenda ou casa), depois mostra um cartão numerado
  `🗂️ N ITENS · revisar`. Dá para mudar pelo número ("2 às 16h", "2 na agenda"), tirar ("tirar 2",
  "pula") e confirmar ou descartar tudo. O "sim" grava com `createTasks` e uma chave derivada da
  mensagem original (`<chave>:batch`).
- Sem IA, ou com a IA fora do ar, o bot pede um item por mensagem; nada é criado com o texto todo.

### Pendências conhecidas

- Lembretes: ver "Lembretes (Fase 8)" abaixo. O log de variantes da persona
  (`persona_message_log`) não foi criado: nos lembretes a variante vem da chave. O estado do treino
  e as dicas já
  existem (`household_members.tutorial_step`, `tutorial_paused`, `tips_seen`; ver
  [onboarding.md](onboarding.md)).
- Cliente PostgREST validado com o Supabase real (26/10/2026): login ES256, 401 sem token ou com
  token adulterado, criar/repetir/concluir/desfazer, preferências, isolamento por casa e chave
  pública sem acesso direto às tabelas.
  A documentação confirma que chaves secretas novas (`sb_secret_`) vão no cabeçalho `apikey` [C].
  O Supabase recusa chave secreta quando o User-Agent parece de navegador (ex.: PowerShell 5.1).

## API HTTP (Fase 3)

O painel fala só com o Worker (`/api/*`, mesmo domínio, sem CORS). O Worker usa a chave secreta
do Supabase; o navegador nunca a recebe.

- **Autenticação:** `Authorization: Bearer <access token do Supabase Auth>`. O Worker verifica a
  assinatura com as chaves públicas do projeto (`/auth/v1/.well-known/jwks.json`, via `jose`),
  além de emissor, audiência `authenticated`, papel e expiração [C]. O token só identifica o
  usuário; casa e pessoa vêm de `household_members.auth_user_id` no banco. Dados de casa/autor
  enviados pelo navegador são ignorados.
- **Idempotência:** toda alteração exige o cabeçalho `Idempotency-Key` (UUID gerado pelo painel),
  gravado como `web:<uuid>`. Clique duplo ou reenvio devolvem o mesmo resultado.
- **Rotas:** `GET /api/health` (pública), `GET /api/me`, `PATCH /api/me/preferences`,
  `GET|POST /api/tasks`, `GET|PATCH /api/tasks/:id`, `POST /api/tasks/:id/(complete|reopen|cancel)`,
  `POST /api/undo`, `POST /api/tasks/:id/photos` (multipart: `file`, `caption`) e
  `DELETE /api/photos/:id`. `GET /api/tasks?module=personal` lista só os itens pessoais de quem
  está logado (sem o parâmetro, só a casa); `POST` aceita `module: "personal"` e
  `remindBeforeMinutes`, e `PATCH` aceita `remindBeforeMinutes`.
- **Respostas:** sempre JSON `{ok, ...}` com `cache-control: no-store`. 401 token inválido,
  403 não é membro, 404 tarefa de outra casa ou inexistente, 409 conflito de negócio,
  413/415 corpo inválido (limite de 16 KB), 503 banco ou chaves de autenticação indisponíveis.
  Erros inesperados viram 500 genérico, sem detalhes internos.

## Painel web (Fase 3)

- **Login:** e-mail e senha pelo Supabase Auth (`@supabase/auth-js`, só o módulo de autenticação).
  A sessão fica no `localStorage` com renovação automática; o painel só conhece a chave
  publicável. Todo dado passa pela API do Worker.
- **Páginas:** resumo (`/`), lista com filtros (`/tarefas`), nova tarefa (`/tarefas/nova`),
  detalhes com ações e histórico (`/tarefas/:id`), calendário semanal/mensal (`/calendario`) e
  preferências (`/preferencias`). A **Agenda** (módulo pessoal) tem lista por dia (`/agenda`),
  novo compromisso (`/agenda/nova`) e os mesmos detalhes (`/agenda/:id`); só o dono vê os itens, e
  o formulário não mostra responsável, esforço, categoria nem cômodo. O resumo segue só com a
  casa. O **calendário** mostra Casa e Agenda juntas: itens da Agenda têm borda azul, fundo claro e
  o ícone 📅 (não depende só de cor), os atrasados ganham fundo avermelhado, e a legenda é também um
  filtro (`?ver=casa` ou `?ver=agenda` na URL; o último módulo visível não se esconde). Quando só
  um módulo está visível, o painel nem busca o outro. O formulário de ambos os módulos tem "Avisar
  antes do prazo" (até 3 antecedências). Roteamento próprio (History API), sem biblioteca.
- **Fuso:** datas exibidas e digitadas no fuso da casa (`households.timezone`), convertidas para
  UTC antes de enviar. Prazo sem hora vira 23:59 do dia; sem data, a tarefa fica sem prazo.
- **Ações:** cada clique gera um `Idempotency-Key` novo; os botões ficam desabilitados durante a
  operação. O aviso mostra o título exato e o que mudou (ex.: novo prazo) e oferece "Desfazer"
  (usa `POST /api/undo`) só quando algo mudou. Se o servidor recusou, o aviso diz o motivo e que
  nada foi alterado; se a resposta não chegou (rede ou 5xx), diz que não conseguiu confirmar,
  recarrega a tela e pede para conferir antes de repetir (`outcomeUnknown`, em `lib/api.ts`).
- **Persona:** rótulos e avisos vêm de `@camarada/persona` (`panelText`, `resultMessage`,
  `failureMessage`), os mesmos usados pelo bot.
  Em `off` os textos são neutros e o mascote some; assuntos sensíveis (saúde, luto, dívidas) usam
  tom neutro em qualquer nível.
- **Segurança:** `apps/web/public/_headers` define CSP (`connect-src 'self' https://*.supabase.co`,
  sem scripts ou estilos inline), `frame-ancestors 'none'`, `nosniff` e `Referrer-Policy`.
- **Validado no navegador** com o Supabase real (26/10/2026): login, resumo, criar com acentos,
  concluir, desfazer, calendário, modo sério e cabeçalhos de segurança.

## Fotos (Fase 4)

- **Armazenamento:** bucket privado `task-photos` (criado pela migration; limite de 5 MB e só
  `image/jpeg`, `image/png`, `image/webp`). Caminho `<casa>/<tarefa>/<foto>.<ext>`, conferido pelo
  banco. Sem políticas de acesso em `storage.objects`: só o Worker (chave secreta) lê e grava.
- **Envio:** o painel reduz a foto para no máximo 1600 px e regrava em JPEG (economiza cota e
  remove metadados como GPS). O Worker valida tamanho (`PHOTO_MAX_BYTES`, padrão 5 MB) e o tipo
  **real** pelos primeiros bytes, ignorando o tipo declarado. Envia ao bucket e só então grava o
  registro (`add_task_photo`); se o registro falhar ou for repetição, o arquivo novo é apagado.
- **Leitura:** `GET /api/tasks/:id` devolve as fotos com URL assinada de 15 minutos (uma chamada
  em lote). O caminho interno nunca sai do Worker. CSP libera `img-src https://*.supabase.co`.
- **Limites e retenção:** até 10 fotos por tarefa. Remover marca `deleted_at`/`deleted_by` (fica
  o registro de quem removeu) e apaga o arquivo do bucket na hora. Se o bucket falhar na remoção,
  sobra um arquivo órfão; a varredura periódica ainda não existe (está no backlog). Fotos de tarefas
  canceladas ou concluídas ficam guardadas; apagar a casa apaga os registros em cascata.
- **Validado com o Supabase real** (26/10/2026): bucket privado e limites, envio, URL temporária,
  sem acesso por endereço público, chave pública, login do usuário ou token adulterado, arquivo
  falso recusado, outra casa sem acesso e remoção apagando o arquivo.

## Telegram (Fase 7)

- **Canal e painel convivem:** o painel continua como acesso visual; o bot manda o link no comando
  `/painel`. O assistente é o mesmo nos dois canais (chave `web:<id>` ou `telegram:<chat>:<id>`).
- **Entrada:** `POST /telegram/webhook`, fora de `/api`, protegida pelo cabeçalho
  `X-Telegram-Bot-Api-Secret-Token` (comparação em tempo constante). Só mensagens de chat privado
  de pessoas vinculadas chegam ao assistente.
- **Vinculação:** código de 12 caracteres hexadecimais, 15 minutos, uso único, guardado só como
  hash SHA-256 em `telegram_link_codes`. Um Telegram não serve a duas pessoas. Desativar o membro
  ou desvincular corta o acesso.
- **Botões na conversa:** cartões de revisão (`✅ Criar`/`❌ Descartar`), confirmações
  (`✅ Sim`/`❌ Não`), perguntas de rascunho/lote (`Sem prazo`, `Sem horário`, `📅 Agenda`/`🏠 Casa`,
  antecedência da Agenda `15 min`/`30 min`/`1 h`/`🌞 Dia todo`,
  `⏭️ Pular item`, `❌ Cancelar`), escolhas numeradas e `↩️ Desfazer` após alterações vêm como botões
  inline no Telegram (`callback_data` `a:<código>:<token>`, 12 bytes) e como botões clicáveis no
  chat do painel (`actions` em `POST /api/assistant`). Os tokens (`token` da pendência atual e
  `undoToken` da última escrita) ficam em `assistant_state`: tocar num cartão antigo, editado, já
  confirmado ou num `Desfazer` ultrapassado não altera o banco, avisa que a opção não vale mais e
  limpa o teclado da mensagem antiga.
- **Comando sem número:** "feito", "ver" ou "cancelar" sozinhos (também "/feito") não agem: o bot
  pergunta "Qual item?" com os números da última lista como botões (códigos `1` a `20`) e guarda a
  ação em `assistant_state` (`pending.kind = 'pick'`) por 2 minutos. Um número válido executa a
  ação; um inexistente mantém a pergunta; qualquer outro texto descarta a ação e segue normalmente.
  "feito3", "/feito 3" e maiúsculas também valem.
- **Isolamento:** o adaptador (`apps/worker/src/telegram.ts`) é a única parte que conhece a API do
  Telegram (`TelegramPort`). O token nunca aparece em logs.
- Passo a passo e limites: [telegram.md](telegram.md).

## Lembretes (Fase 8)

- **Agendador:** dois Cron Triggers do Worker (`wrangler.jsonc`). A cada 5 minutos,
  `claim_reminders` gera os lembretes devidos, cancela os que perderam a validade e reserva um lote
  de até 20. O Worker monta o texto, envia pelo Telegram e grava o resultado com `finish_reminder`.
  Às 06:00 UTC, a limpeza apaga o histórico de lembretes com mais de 60 dias e os treinos
  abandonados (`cleanup_tutorial_tasks`). O Cron também mantém o Supabase Free ativo.
- **Tipos:** `due` (no prazo; ligado por padrão), `overdue` (atraso, um por dia às 09:00, por até
  30 dias; ligado) e `before_24h` (24 h antes; desligado). Cada pessoa escolhe no painel, em
  Preferências (`household_members.remind_*`).
- **Destinatário:** o responsável, ou todas as pessoas ativas com Telegram quando a tarefa é
  coletiva. Tarefas de treino, concluídas, canceladas ou sem prazo não geram lembrete.
- **Silêncio:** nada sai entre `households.quiet_start` e `quiet_end` (padrão de casa nova: 21:00
  às 09:00; início igual ao fim desliga o silêncio, e a casa atual está sem silêncio desde a
  migration `20261207190000_no_quiet_hours`). Para
  calcular horários, o silêncio começa 30 minutos antes (20:30): com o Cron de 5 em 5 minutos, um
  horário como 20:59 seria pulado. Prazo nessa faixa antecipa o lembrete para o fim do silêncio
  anterior (tarefa só com data, 23:59, avisa às 09:00 do dia). O de 24 h vai para o limite mais
  próximo (20:30 ou 09:00) e é omitido se o do prazo sair antes, junto ou já tiver chegado a hora
  dele. Sem silêncio, os lembretes saem a qualquer hora, mas a tarefa só com data continua
  avisando no prazo às 09:00 do dia. Lembretes anteriores à criação da tarefa não são enviados. O lembrete do prazo vale até
  2 h depois; após uma queda longa, os perdidos são descartados, não acumulados.
- **Deduplicação:** `reminder_deliveries.deduplication_key` única por tipo, tarefa, pessoa e prazo
  (ou dia, no atraso). Mudar o prazo gera chave nova e cancela a antiga.
- **Concorrência e retry:** a reserva usa `for update skip locked` e vale 10 minutos (se o Worker
  cair, outro Cron retoma). Falha temporária (429, 5xx, rede) tenta de novo com espera de 2, 4, 8
  e 16 minutos, até 5 tentativas. 400/403 (chat inexistente, bot bloqueado) é falha definitiva.
  Se o envio funcionar e a gravação do resultado falhar, o lembrete pode repetir uma vez.
- **Texto:** `reminderMessage` (`packages/persona/src/reminders.ts`) escolhe a variante pela chave
  (FNV-1a), então um retry usa a mesma frase; "hoje"/"amanhã" e os dias de atraso são calculados
  no momento do envio. O lembrete leva o botão "Abrir tarefa".
- **Botões do lembrete:** todo lembrete leva "✅ Concluir", "⏰ Adiar 1 h" e "📅 Amanhã"
  (`callback_data` `r:<c|h|t>:<id do envio>`). O webhook recebe `callback_query` (o
  `telegram:webhook set` inclui `callback_query` em `allowed_updates`) e chama `reminder_action`,
  que trava a tarefa e roda tudo na mesma transação. Só quem recebeu o aviso age. Se a tarefa já
  foi concluída ou cancelada, teve o prazo alterado ou deixou de ser da pessoa, nada é feito e o
  aviso informa o motivo (`stale`). Concluir usa `complete_task`; um segundo toque cai em "já
  concluída", então uma série não gera outra ocorrência. Adiar não mexe no prazo nem na
  recorrência: cria um envio `snoozed` para a pessoa (1 h depois, ou 09:00 do dia seguinte, a
  hora do lembrete de atraso da casa), com chave `snooze:<envio>:<ação>`, então o mesmo botão
  tocado de novo não duplica. Um novo adiamento substitui o pendente. Enquanto o adiado espera
  (ou se o horário dos avisos automáticos é anterior a ele), os avisos automáticos da mesma tarefa
  e pessoa ficam em silêncio (`_reminder_candidates_unmuted`). O adiado respeita o silêncio da
  casa, perde a validade se a tarefa mudar (`reminder_deliveries.task_due_at`) e usa o texto de
  "no prazo" ou de "atraso" conforme o prazo já passou.
- **Avisos com antecedência por tarefa:** `tasks.remind_before_minutes` guarda até 3
  antecedências distintas (5 min a 7 dias antes do prazo), definidas ao criar ou editar a tarefa
  (`remindBeforeMinutes` na API, no formulário do painel e pelo bot: "me avisa 1 hora antes"). Cada uma gera um lembrete `before`
  (`reminder_deliveries.offset_minutes`), enviado aos mesmos destinatários, independentemente das
  preferências `remind_*` de cada pessoa. O horário segue o fuso e o silêncio da casa: se cair no
  silêncio, vai para o limite mais próximo que ainda seja anterior ao prazo, senão para o fim do
  silêncio anterior; nunca sai depois do prazo nem junto do lembrete do prazo. Valem as mesmas
  regras de deduplicação, retry e criação (sem aviso anterior à criação da tarefa). Mudar o prazo
  ou as antecedências, concluir ou cancelar cancela os avisos pendentes; os já enviados ficam. A
  próxima ocorrência da série herda as antecedências, e "desfazer" as restaura. O texto reaproveita
  o do aviso de 24 h.
- **Modo dos avisos por item:** `tasks.reminder_mode` (`default` | `custom`) e `tasks.remind_at_due`.
  Em `default` nada muda: valem as preferências da pessoa (24 h antes, no prazo, atrasadas) mais as
  antecedências do item. Em `custom` (escolhido no formulário, "Escolher para este item"), só saem
  as antecedências do item e, se `remind_at_due`, um aviso na hora do prazo (que substitui a
  preferência "No prazo" da pessoa); o aviso de 24 h e o diário de atraso ficam desligados. Sem
  antecedências e sem aviso na hora, o item fica em silêncio. Silêncio e fuso da casa continuam
  valendo; a série herda o modo e "desfazer" o restaura. Regra em `_reminder_candidates`
  (migration `20261204150000_alert_settings`).
- **"Dia todo" na Agenda (bot):** item sem horário certo vence às 23:59 do dia, em modo `custom`,
  sem aviso na hora, com antecedências 959, 719 e 479 min, ou seja, avisos às 8h, 12h e 16h. Os
  textos (`alertLabels` em `packages/persona`) mostram essas antecedências como horário. O silêncio
  da casa continua valendo: com `quiet_end` às 09:00, o aviso das 8h sai às 9h. O lote passa o
  modo em `create_tasks` (migration `20261207180000_batch_alert_mode`).
- **Ajustes da casa** (sem tela no painel por enquanto; altere por SQL): `quiet_start`,
  `quiet_end` (iguais = sem silêncio; para voltar ao padrão:
  `update households set quiet_start = '21:00', quiet_end = '09:00';`), `overdue_reminder_time` e
  `overdue_reminder_days` (0 = todo dia, até 1 ano).

## Por que não WhatsApp (por enquanto)

- Groups API exige Official Business Account (verificação de empresa); não concedida a contas de
  teste nem a funcionários; máximo 8 participantes; sem mensagens interativas em grupo [C].
- Fora da janela de 24 h, só modelos aprovados; `utility` é sempre cobrado (desde 01/10/2026, até
  dentro da janela) [C].
- Respostas comuns: 1.000 grátis/mês por número; sem cartão, a Meta para de entregar depois [C].
- O número registrado na Cloud API não pode ser usado no app WhatsApp [C].
- Automação não oficial do WhatsApp não será usada sem aprovação explícita (risco de banimento).
