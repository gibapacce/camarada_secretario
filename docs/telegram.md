# Telegram: configuração do bot

O bot conversa só em **chat privado** com pessoas vinculadas a um membro da casa. O painel segue
disponível como acesso visual: o comando `/painel` manda o link.

## Como funciona

```text
Telegram ──POST /telegram/webhook (cabeçalho com o segredo)──> Worker
  1. confere o segredo (constante no tempo) e o tamanho do corpo
  2. ignora o que não é mensagem em chat privado (grupos, bots, edições)
  3. descobre a pessoa pelo id do Telegram (`household_members.telegram_user_id`)
  4. desconhecido: só aceita "/start CÓDIGO"; qualquer outra coisa recebe orientação
  5. conhecido: o assistente responde, com a chave `telegram:<chat>:<mensagem>`
```

- **Idempotência:** a chave por mensagem vem do assistente. Se o Telegram repetir o envio, a
  tarefa não duplica e a resposta é a mesma. Falha ao enviar a resposta devolve 502 para o
  Telegram tentar de novo.
- **Segurança:** o token nunca vai em log (erros de envio perdem a URL), o texto é enviado sem
  formatação (nenhum `parse_mode`), e quem não estiver vinculado não grava nada. Desativar a pessoa
  em `household_members.is_active` corta o acesso na hora.
- **Vinculação:** no painel, em Preferências, "Gerar código". O código tem 12 caracteres, vale
  15 minutos, serve uma vez e só o hash fica no banco. A pessoa envia `/start CÓDIGO` ao bot (ou
  toca no link `t.me/<bot>?start=<código>`).
- **Fotos:** por enquanto o bot só entende texto; para fotos ele orienta a usar o painel.
- **Casa e Agenda:** o bot cuida dos dois módulos sem misturá-los. As respostas saem em cartão com
  cabeçalho que diz o que é (`📋 TAREFA · criada`, `📅 COMPROMISSO · criado`).
  - **Nada é criado sem confirmação:** o bot pergunta o que falta, um campo por vez, e mostra um
    cartão `· revisar`; só grava com "sim" ("não" ou "cancela" descartam). Na Agenda, o que lembrar,
    o dia e o horário são obrigatórios; na casa ele pergunta o prazo, mas aceita "sem prazo" ou
    "sem horário". Na Agenda, com horário, o bot pergunta quanto tempo antes avisar, com botões
    `15 min`, `30 min`, `1 h` e `🌞 Dia todo (8h, 12h e 16h)`; também aceita "2 h", "1 dia" ou
    "sem aviso". "Dia todo" (também aceito no lugar do horário) tira a hora: o item vence às 23:59 e
    avisa às 8h, 12h e 16h daquele dia, sem outros avisos. Na casa, com horário, o aviso sugerido é
    1 hora antes. No cartão, dá para mudar com
    "às 16h", "sexta", "avisa 30 min antes", "sem aviso" ou "nome: …". Outro pedido no meio deixa o
    rascunho de lado, e o rascunho vence em 30 minutos. Um "sim" repetido não duplica: a gravação
    usa uma chave derivada da mensagem que abriu o rascunho. O passo 1 da Missão de Treino continua
    gravando direto.
  - **Vários itens numa mensagem:** "me lembra de tomar o remédio às 9h, ligar pro banco às 14h e
    pagar a luz de noite", ou um item por linha (até 10). A IA separa os itens, o bot pergunta o que
    falta em cada um e mostra um cartão único numerado. Para mudar: "2 às 16h", "2 na agenda",
    "tirar 2"; "sim" grava todos de uma vez e "desfazer" cancela o lote inteiro. Sem IA, o bot pede
    um item por mensagem. Quando a IA demora (até ~40 s no plano gratuito do Gemini), o bot mostra
    "digitando…".
  - **Agenda (pessoal, só você vê):** "me lembra de ir ao dentista quinta às 15h", "agendar reunião
    sexta às 14h" ou "… na minha agenda". Dá para pedir avisos: "me avisa 1 dia antes e 1 hora
    antes" (até 3, de 5 min a 7 dias; exigem data). `/agenda` lista só os seus compromissos.
    Concluir, adiar e cancelar funcionam por número ou por nome, só para os seus itens.
  - **Casa:** "nova tarefa: …", `/pendentes`, `/resumo` e `/hoje` (vence hoje e atrasadas)
    nunca incluem itens da Agenda.
  - **Em dúvida:** assuntos com cara de compromisso sem o módulo dito ("tenho que ir ao dentista
    quinta às 15h") geram uma pergunta, "Agenda ou casa?", e nada é gravado antes da resposta.
    "nova tarefa: …" sempre cria na casa.

## Passo a passo

1. **Criar o bot:** no Telegram, converse com `@BotFather`, envie `/newbot` e siga as perguntas.
   Guarde o token e o nome de usuário do bot (termina em `bot`). O token é um segredo: não envie em
   chat, issue ou commit.
2. **Segredos locais:** copie o modelo de [.env.example](../.env.example) para
   `apps/worker/.dev.vars` e preencha `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` (invente um
   texto aleatório de 16 a 256 caracteres, só letras, números, `_` e `-`), `TELEGRAM_BOT_USERNAME`
   (sem `@`) e, depois da publicação, `PANEL_URL` (https).
3. **Publicar o Worker** (Fase 9). Em produção, use `npx wrangler secret put TELEGRAM_BOT_TOKEN` e
   o mesmo para `TELEGRAM_WEBHOOK_SECRET`.
4. **Registrar o webhook e os comandos do bot:**

   ```powershell
   npm run telegram:webhook -- set https://SEU-WORKER.workers.dev/telegram/webhook
   npm run telegram:webhook -- info
   ```

   O script lê os segredos de `apps/worker/.dev.vars` ou do ambiente e nunca os imprime. Ele também
   atualiza o menu de comandos do bot (`/hoje` e `/agenda` entram ao rodar `set` de novo). Rode
   `set` de novo depois de publicar a versão com os botões do lembrete: é ele que passa a receber
   o toque nos botões (`callback_query`).

5. **Vincular cada pessoa:** painel → Preferências → Telegram → "Gerar código" → enviar ao bot.

`npm run telegram:webhook -- delete` remove o webhook.

## Testar sem publicar

O webhook exige HTTPS público para o Telegram chamar. Sem publicar, os testes automatizados
(`apps/worker/src/telegram.test.ts`) cobrem o fluxo inteiro com um Telegram simulado. Para um teste
manual com o Worker local (`npm run dev`), envie uma atualização falsa:

```powershell
$h = @{ 'x-telegram-bot-api-secret-token' = $env:TELEGRAM_WEBHOOK_SECRET }
$body = '{"update_id":1,"message":{"message_id":1,"from":{"id":1,"is_bot":false},"chat":{"id":1,"type":"private"},"text":"ajuda"}}'
Invoke-WebRequest http://localhost:8787/telegram/webhook -Method Post -Headers $h -ContentType 'application/json' -Body $body
```

Sem vinculação, o Worker tentará responder ao Telegram de verdade e o envio falha (502).

## Limites conhecidos

- Só chat privado (grupos ficam para depois; com o modo de privacidade o bot só veria comandos).
- Sem fotos, sem áudio.
- Lembretes: no prazo, de atraso, 24 h antes e avisos antes do prazo por tarefa (até 3, pedidos no
  painel ou pelo bot), configuráveis por pessoa no painel (veja
  "Lembretes (Fase 8)" em [architecture.md](architecture.md)). Exigem `telegram_chat_id`, gravado
  na vinculação. Saem com uma saudação ("Olá, camarada, lembre que:") e, na linha seguinte,
  `08/12 | 20h00 | 🚌 Buscar Iuri na rodoviária`, com os botões
  Concluir, Adiar 1 h e Amanhã (adiar muda só o aviso, nunca o prazo).
- Mensagens repetidas pelo Telegram após uma falha podem gerar a mesma resposta duas vezes; os
  dados nunca duplicam.
