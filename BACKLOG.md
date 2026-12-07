# BACKLOG — Chatbot de Tarefas Domésticas

Categorias: `[BUG]` · `[BACKEND]` · `[IA]` · `[FEAT]` · `[UX]`
Regra: faça agora só se bloqueia o que estou construindo, ou se leva ~15 min no código em que já estou mexendo. O resto fica aqui.
Revisão: 1x por semana. Apague o que não faz mais sentido.
Cada item vira uma branch própria (`feat/`, `fix/`, `docs/`, `chore/`) quando sair do backlog; nenhuma mudança vai direto no `main`.
Ao concluir, o item sai daqui e vai para [docs/concluidos.md](docs/concluidos.md), na mesma PR.

## 🔥 Agora (máx. 3)

- [ ] **[BUG] Tornar o backup restaurável e detectar cópias incompletas** — o roteiro atual não trata `task_events.seq` (`GENERATED ALWAYS AS IDENTITY`), e o script termina com sucesso mesmo se fotos solicitadas falharem. Aceite: restaurar uma cópia com tarefas recorrentes, histórico e fotos em ambiente descartável; preservar a ordem dos eventos e garantir que o próximo evento não colida com a sequência restaurada; sinalizar cópia parcial com saída diferente de zero. ([script de backup](scripts/backup.mjs), [roteiro de recuperação](docs/operacao.md), [migração da sequência](supabase/migrations/20261026170000_event_sequence.sql))
- [ ] **[BUG] Fazer o botão “Desfazer” reverter a ação exibida no aviso** — hoje ele desfaz a última ação da pessoa, que pode já ser outra feita no Telegram ou em outra aba. Aceite: se o aviso se refere à tarefa A e depois a pessoa altera B em outro canal, clicar em “Desfazer” nunca altera B; a ação original é revertida se ainda for válida, ou o painel explica o conflito. O comando genérico do bot continua desfazendo a última ação. ([painel](apps/web/src/App.tsx), [regra de desfazer](supabase/migrations/20261026170000_event_sequence.sql))

## 📥 Próximos

Ordem sugerida: maior ganho no dia a dia primeiro.

- [ ] **[IA] Entender vários lembretes ou tarefas numa mesma mensagem** — hoje "me lembra de X às 9h, Y às 14h e Z de noite" vira um único item com o texto inteiro, porque as regras capturam "me lembra de…" antes da IA, e a IA só devolve uma intenção (`title` e `when` únicos, entrada de 500 caracteres, `max_tokens: 200`). Detectar mensagens compostas (mais de uma data/hora, várias linhas ou marcadores) e mandá-las direto à IA. A IA passa a devolver `items[]` (máx. 10), e as datas continuam passando por `parseWhen` (sem prazo inventado). Cada item passa pelo rascunho com perguntas (já existe para um item, ver `continueDraft` no motor), e o resultado aparece num cartão único numerado para confirmar. Aceite: o lote é gravado numa operação só e o "desfazer" remove o lote inteiro. Se a IA falhar, o bot pede um item por mensagem em vez de criar um item com o texto todo. ([motor](packages/assistant/src/engine.ts), [modelo](packages/assistant/src/model.ts), [regras](packages/assistant/src/rules.ts))
- [ ] **[BACKEND] Repetir ações do painel sem duplicar alterações** — o painel e o chat geram outra chave a cada tentativa e podem afirmar que nada foi registrado mesmo quando só a resposta se perdeu. Aceite: ao perder a resposta de uma criação aceita pelo servidor, oferecer reenvio com a mesma chave, sem gerar outra tarefa e sem perder os dados digitados. ([painel](apps/web/src/App.tsx), [conversa](apps/web/src/pages/ChatPage.tsx), [cliente da API](apps/web/src/lib/api.ts))
- [ ] **[UX] Busca, filtros e paginação na lista de tarefas** — situação e responsável já existem; adicionar busca por texto (incluindo equivalência com e sem acentos), filtros por cômodo/categoria e ordenação por prazo ou prioridade. Aceite: filtros ficam na URL, a busca encontra resultados além dos 200 primeiros e voltar dos detalhes preserva a lista filtrada. ([lista](apps/web/src/pages/TasksPage.tsx), [consulta atual](supabase/migrations/20261026120100_task_functions.sql))
- [ ] **[FEAT] Configurar e editar séries recorrentes no painel** — exibir a regra nos detalhes e distinguir “só esta ocorrência” de “esta e as próximas”. Aceite: mudar dia ou horário da série não altera ocorrências concluídas nem apaga o histórico; mostrar a próxima data antes de salvar. ([detalhes da tarefa](apps/web/src/pages/TaskDetailsPage.tsx), [formulário](apps/web/src/components/TaskForm.tsx))
- [ ] **[BACKEND] Fazer a fila de lembretes respeitar a tentativa atual e os limites do Telegram** — hoje o término identifica o envio só pelo ID do lembrete, e a espera exponencial não considera o intervalo recomendado pelo Telegram em respostas 429. Aceite: uma tentativa cuja reserva expirou não pode sobrescrever a mais recente; respeitar `retry_after` quando informado e registrar falhas sem conteúdo das tarefas. ([entrega](apps/worker/src/reminders.ts), [fila no banco](supabase/migrations/20261123100000_reminders.sql))
- [ ] **[FEAT] Envio automático dos resumos diário e semanal pelo Telegram** — o resumo semanal sob demanda já existe. Permitir adesão e horário por pessoa; respeitar o fuso e o silêncio da casa e evitar reenvio do mesmo período após nova execução do cron. ([regras do assistente](packages/assistant/src/rules.ts), [arquitetura dos lembretes](docs/architecture.md))
- [ ] **[UX] Mensagens do bot menos poluídas e mais arejadas** — hoje há emoji demais e o texto fica apertado. Aceite: no máximo um emoji por mensagem ou por bloco (cabeçalho do cartão), linhas de fatos sem emoji repetido, linha em branco entre blocos e botões/links no fim; vale para confirmações, detalhes, listas e lembretes, nos três níveis da persona e com versão neutra. Revisar os testes de texto junto. ([cartão](packages/persona/src/card.ts), [resultados](packages/persona/src/results.ts), [lembretes](packages/persona/src/reminders.ts), [respostas](packages/assistant/src/replies.ts), [persona](docs/persona.md))
- [ ] **[FEAT] Agenda do dia enviada de manhã cedo pelo Telegram** — todo dia, no começo da manhã, mandar a cada pessoa os itens pendentes da **Agenda pessoal** daquele dia (compromissos e lembretes); tarefas da casa ficam de fora. Se não houver nada pendente, não envia nada. Aceite: horário por pessoa (com opção de desligar) nas Preferências, respeitando o fuso e o silêncio da casa; o mesmo dia nunca é enviado duas vezes após nova execução do cron; itens concluídos ou cancelados antes do envio não entram; mensagem em cartão, ordenada por horário, com os avisos já marcados em cada item. Pode compartilhar a infraestrutura do "Envio automático dos resumos". ([fila de lembretes](apps/worker/src/reminders.ts), [consulta no banco](supabase/migrations/20261123100000_reminders.sql), [Preferências](apps/web/src/pages/PreferencesPage.tsx))
- [ ] **[FEAT] Avisar a outra pessoa pelo Telegram** — quando uma tarefa for atribuída a ela, ou quando uma tarefa coletiva for concluída ("Deise concluiu: lavar a louça")
- [ ] **[FEAT] Criar tarefa recorrente pela conversa** — "toda segunda lavar o banheiro", "todo dia 5 pagar a internet"; começar por padrões determinísticos e confirmar a frequência e a primeira data antes de gravar.
- [ ] **[UX] Painel instalável no celular (PWA)** — manifest, ícone do mascote e favicon; abre em tela cheia como app
- [ ] **[FEAT] Ajustar horário de silêncio e do lembrete de atraso pelo painel** — hoje só por SQL (`households`)
- [ ] **[BACKEND] Limpar fotos órfãs e dados transitórios vencidos** — aproveitar o cron diário para limpar em lotes. Começar a limpeza de fotos em modo de simulação e só remover arquivos antigos sem registro ativo, sem interferir em uploads em andamento. Definir prazo de retenção das chaves de idempotência antes de apagá-las, preservando a janela de reenvio. ([limpeza atual](apps/worker/src/reminders.ts), [arquitetura de fotos](docs/architecture.md))
- [ ] **[BACKEND] Cobrir fluxos principais com teste de navegador na CI** — complementar os testes React e PGlite existentes com um fluxo de login → criação → conclusão → desfazer, e outro de resposta perdida → reenvio, usando dados locais ou simulados, sem gravar no Supabase de produção. ([CI atual](.github/workflows/ci.yml), [testes do painel](apps/web/src/App.test.tsx))

## 🧊 Ideias

### Telegram

- [ ] **[UX] Botões "Criar" e "Descartar" no cartão de revisão** — hoje a confirmação é por texto ("sim"/"não"); reaproveitar os botões inline dos lembretes. O botão confirma só o rascunho exibido naquele cartão e não age se ele já foi gravado, descartado ou substituído. ([motor](packages/assistant/src/engine.ts), [webhook](apps/worker/src/telegram.ts))
- [ ] **[FEAT] Fotos pelo Telegram** — anexar foto a uma tarefa (ou como prova ao concluir) direto na conversa; hoje só pelo painel
- [ ] **[IA] Mensagens de voz** — transcrever áudio com Workers AI (Whisper) e tratar como texto; verificar cota gratuita
- [ ] **[FEAT] Grupo do casal no Telegram** — bot no grupo respondendo a menções e comandos, além do chat privado

### Painel

- [ ] **[UX] Manter a conversa ao trocar de aba** — hoje o histórico da página "Conversar" some; manter rascunho e mensagens na sessão do painel, com botão para limpar e sem mostrar o histórico ao trocar de conta no mesmo aparelho. ([página de conversa](apps/web/src/pages/ChatPage.tsx))
- [ ] **[UX] Modo escuro** — seguir a preferência do sistema (`prefers-color-scheme`)
- [ ] **[UX] Oferecer visão de agenda no celular** — permitir ler os títulos completos em uma lista por dia e navegar com teclado. Aceite: o botão “Hoje” mantém o modo escolhido, e erro de carregamento oferece “Tentar novamente” sem parecer um calendário vazio. ([calendário](apps/web/src/pages/CalendarPage.tsx))
- [ ] **[UX] Recuperar fotos com link expirado sem recarregar a página** — hoje as URLs das fotos são temporárias e a galeria não trata falha ao carregar uma imagem com URL. Aceite: renovar o link ao tentar novamente e mostrar um estado de erro com ação acessível se a imagem continuar indisponível. ([galeria](apps/web/src/components/PhotoSection.tsx), [arquitetura de fotos](docs/architecture.md))
- [ ] **[FEAT] Histórico de lembretes enviados** — em Preferências ou na tarefa: o que saiu, quando, e falhas (transparência e depuração)
- [ ] **[FEAT] Gerenciar pessoas da casa** — dono convida, renomeia e desativa membros pelo painel; hoje é por SQL
- [ ] **[FEAT] Painel de administração para o dono da casa** — página restrita ao papel `owner` para alterar configurações hoje feitas só por SQL (fuso, horário de silêncio e lembrete de atraso, pessoas da casa), reunindo os itens "Ajustar horário de silêncio" e "Gerenciar pessoas da casa". Aceite: a rota e a API de administração negam quem não é `owner`, sempre com a casa vinda do banco (nunca do corpo); cada mudança valida o valor, registra quem alterou e quando, e mostra o resultado no painel; membro comum não vê o menu nem acessa a URL direta. ([papel `owner`](supabase/migrations/20261026120000_core_schema.sql), [contexto do membro](supabase/migrations/20261026150000_member_context.sql), [rotas](apps/worker/src/api.ts))
- [ ] **[FEAT] Exportar dados pelo painel** — botão de download (JSON/CSV) do backup, sem precisar rodar script

### Tarefas

- [ ] **[FEAT] Balanço justo do coletivo** — esforço e tarefas concluídas por pessoa na semana/mês, com o tom da persona (o campo `effort` já existe)
- [ ] **[FEAT] Checklist dentro da tarefa** — subitens (ex.: "Faxina: banheiro, cozinha, quartos") marcados um a um
- [ ] **[FEAT] Atalhos para tarefas frequentes** — modelos com responsável, esforço e cômodo prontos
- [ ] **[FEAT] Lista de compras** — itens rápidos, marcar como comprado, pelo bot ("comprar leite") e pelo painel
- [ ] **[FEAT] Calendário no Google/Apple (feed iCal)** — link privado e assinado com as tarefas com prazo

### IA

- [ ] **[IA] Sugerir responsável e prazo** — com base no histórico (quem costuma fazer, de quanto em quanto tempo), sempre como sugestão confirmável
