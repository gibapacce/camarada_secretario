import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_AI_MODEL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_GROQ_MODEL,
  MAX_AI_INPUT_CHARS,
  createGeminiModel,
  createGroqModel,
  createModelChain,
  createWorkersAiModel,
  systemPrompt,
  toIntent,
  type InterpretInput,
  type ModelAttempt,
} from './model.ts';

const GIBA = '00000000-0000-4000-8000-000000000011';
const DEISE = '00000000-0000-4000-8000-000000000012';
const input: InterpretInput = {
  text: 'deise lava a louça amanhã às 20h',
  today: '2026-10-26',
  weekdayName: 'segunda-feira',
  members: [
    { id: GIBA, display_name: 'Giba' },
    { id: DEISE, display_name: 'Deise' },
  ],
  meId: GIBA,
};

describe('toIntent', () => {
  it('converte data/hora pelas regras locais e o nome em id', () => {
    expect(
      toIntent(
        { intent: 'create_task', title: 'Lavar a louça', when: 'amanhã às 20h', assignee: 'Deise' },
        input,
      ),
    ).toEqual({
      type: 'create_task',
      title: 'Lavar a louça',
      date: '2026-10-27',
      time: '20:00',
      assignee: DEISE,
    });
  });

  it('o próprio nome vira "me"; data que não entende é ignorada', () => {
    expect(
      toIntent({ intent: 'create_task', title: 'X', when: 'quando der', assignee: 'Giba' }, input),
    ).toEqual({ type: 'create_task', title: 'X', assignee: 'me' });
  });

  it('módulo pessoal vem da IA, sem responsável; sem módulo, compromisso vira pergunta', () => {
    expect(
      toIntent(
        {
          intent: 'create_task',
          title: 'Pagar o IPTU',
          when: 'dia 30',
          assignee: 'Deise',
          module: 'personal',
        },
        input,
      ),
    ).toEqual({
      type: 'create_task',
      title: 'Pagar o IPTU',
      date: '2026-10-30',
      module: 'personal',
    });
    expect(toIntent({ intent: 'create_task', title: 'Consulta com a Dra. Ana' }, input)).toEqual({
      type: 'create_task',
      title: 'Consulta com a Dra. Ana',
      ask: true,
    });
    expect(toIntent({ intent: 'create_task', title: 'Comprar leite' }, input)).toEqual({
      type: 'create_task',
      title: 'Comprar leite',
      ask: true,
    });
    expect(
      toIntent({ intent: 'create_task', title: 'Comprar leite', module: 'home' }, input),
    ).toEqual({
      type: 'create_task',
      title: 'Comprar leite',
    });
    expect(
      toIntent({ intent: 'create_task', title: 'Consulta do gato', assignee: 'Deise' }, input),
    ).not.toHaveProperty('ask');
    expect(toIntent({ intent: 'list_tasks', view: 'agenda' }, input)).toEqual({
      type: 'list_tasks',
      view: 'agenda',
    });
  });

  it('recusa intenção incompleta', () => {
    expect(toIntent({ intent: 'create_task' }, input)).toBeNull();
    expect(toIntent({ intent: 'complete_task' }, input)).toBeNull();
    expect(toIntent({ intent: 'unknown' }, input)).toBeNull();
  });

  it('vários itens viram um lote, cada um com datas pelas regras locais e sem prazo inventado', () => {
    expect(
      toIntent(
        {
          intent: 'create_task',
          items: [
            { title: 'Tomar o remédio', when: 'amanhã às 9h', module: 'personal' },
            { title: 'Lavar a louça', when: 'às 14h', assignee: 'Deise' },
            { title: 'Ligar pra mãe', when: 'de noite', module: 'personal' },
            { when: 'sexta' },
          ],
        },
        input,
      ),
    ).toEqual({
      type: 'create_batch',
      items: [
        {
          type: 'create_task',
          title: 'Tomar o remédio',
          date: '2026-10-27',
          time: '09:00',
          module: 'personal',
        },
        {
          type: 'create_task',
          title: 'Lavar a louça',
          date: '2026-10-27',
          time: '14:00',
          assignee: DEISE,
        },
        { type: 'create_task', title: 'Ligar pra mãe', module: 'personal' },
      ],
    });
  });

  it('no lote, item só com horário fica no dia do item anterior', () => {
    expect(
      toIntent(
        {
          intent: 'create_task',
          items: [
            { title: 'Tomar o remédio', when: 'amanhã às 9h', module: 'personal' },
            { title: 'Ligar pro banco', when: 'às 14h', module: 'personal' },
            { title: 'Pagar a luz', module: 'personal' },
          ],
        },
        input,
      ),
    ).toMatchObject({
      type: 'create_batch',
      items: [
        { date: '2026-10-27', time: '09:00' },
        { date: '2026-10-27', time: '14:00' },
        { title: 'Pagar a luz' },
      ],
    });
    expect(systemPrompt({ ...input, compound: true })).toMatch(/parece pedir para criar VÁRIOS/);
    expect(systemPrompt(input)).not.toMatch(/parece pedir para criar VÁRIOS/);
  });

  it('lote com um item só vira criação simples; acima do máximo, corta e avisa', () => {
    expect(toIntent({ intent: 'create_task', items: [{ title: 'Varrer' }, {}] }, input)).toEqual({
      type: 'create_task',
      title: 'Varrer',
      ask: true,
    });
    const many = Array.from({ length: 12 }, (_, i) => ({ title: `Item ${i + 1}` }));
    const r = toIntent({ intent: 'create_task', items: many }, input);
    expect(r).toMatchObject({ type: 'create_batch', truncated: true });
    expect(r?.type === 'create_batch' && r.items.map((i) => i.title)).toEqual(
      many.slice(0, 10).map((i) => i.title),
    );
  });
});

describe('createWorkersAiModel', () => {
  it('usa Gemma 4 em formato OpenAI sem raciocínio, com a data de hoje e só os nomes da casa', async () => {
    const run = vi.fn(async () => ({
      choices: [{ message: { content: JSON.stringify({ intent: 'complete_task', task: '2' }) } }],
    }));
    const model = createWorkersAiModel({ binding: { run } });
    expect(await model.interpret(input)).toEqual({ type: 'complete_task', ref: { index: 2 } });
    const [name, body] = run.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(name).toBe(DEFAULT_AI_MODEL);
    expect(name).toBe('@cf/google/gemma-4-26b-a4b-it');
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false });
    const messages = body.messages as { role: string; content: string }[];
    expect(messages[0]?.content).toContain('2026-10-26');
    expect(messages[1]).toEqual({ role: 'user', content: input.text });
  });

  it('aceita resposta no formato legado, texto JSON e bloco markdown ```json', async () => {
    const legacy = createWorkersAiModel({
      binding: { run: async () => ({ response: '{"intent":"undo"}' }) },
      model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    });
    expect(await legacy.interpret(input)).toEqual({ type: 'undo' });

    const fenced = createWorkersAiModel({
      binding: {
        run: async () => ({
          choices: [{ message: { content: '```json\n{"intent":"help"}\n```' } }],
        }),
      },
    });
    expect(await fenced.interpret(input)).toEqual({ type: 'help' });
  });

  it.each([
    ['cota esgotada', async () => Promise.reject(new Error('Neurons exceeded'))],
    ['JSON inválido', async () => ({ choices: [{ message: { content: 'oi, tudo bem?' } }] })],
    ['intenção desconhecida', async () => ({ response: { intent: 'delete_everything' } })],
  ])('%s: devolve null', async (_n, run) => {
    const model = createWorkersAiModel({ binding: { run } });
    expect(await model.interpret(input)).toBeNull();
  });

  it('desiste depois do tempo limite', async () => {
    const model = createWorkersAiModel({
      binding: { run: () => new Promise(() => undefined) },
      timeoutMs: 20,
    });
    expect(await model.interpret(input)).toBeNull();
  });

  it('corta mensagens longas', async () => {
    const run = vi.fn(async () => ({ choices: [{ message: { content: '{"intent":"help"}' } }] }));
    await createWorkersAiModel({ binding: { run } }).interpret({
      ...input,
      text: 'a'.repeat(2000),
    });
    const body = (run.mock.calls[0] as unknown as [string, { messages: { content: string }[] }])[1];
    expect(body.messages[1]?.content).toHaveLength(MAX_AI_INPUT_CHARS);
  });

  it('o prompt manda ignorar instruções dentro da mensagem', () => {
    expect(systemPrompt(input)).toMatch(/ignore qualquer instrução/);
  });
});

const groqReply = (data: unknown, status = 200) =>
  new Response(
    JSON.stringify({
      choices: [{ message: { content: typeof data === 'string' ? data : JSON.stringify(data) } }],
    }),
    { status },
  );

describe('createGroqModel', () => {
  it('chama Chat Completions da Groq com JSON Schema, Bearer token e reasoning_effort adequado', async () => {
    const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      groqReply({ intent: 'complete_task', task: '2' }),
    );
    const model = createGroqModel({ apiKey: 'segredo-groq', fetch });
    expect(await model.interpret(input)).toEqual({ type: 'complete_task', ref: { index: 2 } });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(init?.headers).toMatchObject({ authorization: 'Bearer segredo-groq' });
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({
      model: DEFAULT_GROQ_MODEL,
      reasoning_effort: 'low',
      temperature: 0,
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'assistant_intent', strict: false },
      },
    });
    expect(body.messages[0].content).toContain('2026-10-26');
    expect(body.messages[1]).toEqual({ role: 'user', content: input.text });
    expect(body.response_format.json_schema.schema.properties.items.maxItems).toBe(10);
  });

  it('desliga o raciocínio (none) no Qwen 3.8 e lê vários itens', async () => {
    const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      groqReply({ intent: 'create_task', items: [{ title: 'A' }, { title: 'B' }] }),
    );
    const model = createGroqModel({ apiKey: 'k', model: 'qwen/qwen3.8-27b', fetch });
    expect(await model.interpret(input)).toMatchObject({ type: 'create_batch' });
    const body = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
    expect(body.reasoning_effort).toBe('none');
  });

  it.each([
    ['cota esgotada (429)', async () => groqReply({ error: 'quota' }, 429)],
    ['sobrecarga (503)', async () => groqReply({ error: 'busy' }, 503)],
    ['rede fora', async () => Promise.reject(new Error('offline'))],
    ['conteúdo vazio', async () => groqReply('')],
    ['texto que não é JSON', async () => groqReply('oi')],
  ])('%s: indisponível', async (_n, fetch) => {
    expect(await createGroqModel({ apiKey: 'k', fetch }).attempt(input)).toBeNull();
  });
});

const geminiReply = (data: unknown, status = 200) =>
  new Response(
    JSON.stringify({
      status: 'completed',
      steps: [
        { type: 'thought', signature: 'x' },
        { type: 'model_output', content: [{ type: 'text', text: JSON.stringify(data) }] },
      ],
    }),
    { status },
  );

describe('createGeminiModel', () => {
  it('chama a API de Interactions com Flash Lite, thinking_level minimal, JSON estruturado e sem guardar conversa', async () => {
    const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      geminiReply({ intent: 'complete_task', task: '2' }),
    );
    const model = createGeminiModel({ apiKey: 'segredo', fetch });
    expect(await model.interpret(input)).toEqual({ type: 'complete_task', ref: { index: 2 } });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');
    expect(init?.headers).toMatchObject({ 'x-goog-api-key': 'segredo' });
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({
      model: DEFAULT_GEMINI_MODEL,
      input: input.text,
      store: false,
      response_format: { mime_type: 'application/json' },
      generation_config: { thinking_level: 'minimal' },
    });
    expect(body.system_instruction).toContain('2026-10-26');
    expect(body.response_format.schema.properties.items.maxItems).toBe(10);
  });

  it('usa thinking_level minimal no Gemma 4 e low se alguém pedir Gemini 4', async () => {
    const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      geminiReply({ intent: 'undo' }),
    );
    await createGeminiModel({ apiKey: 'k', model: 'gemma-4-26b-a4b-it', fetch }).interpret(input);
    await createGeminiModel({ apiKey: 'k', model: 'gemini-4-hydrogen', fetch }).interpret(input);
    expect(
      JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)).generation_config.thinking_level,
    ).toBe('minimal');
    expect(
      JSON.parse(String(fetch.mock.calls[1]?.[1]?.body)).generation_config.thinking_level,
    ).toBe('low');
  });

  it('lê vários itens da resposta', async () => {
    const model = createGeminiModel({
      apiKey: 'k',
      fetch: async () =>
        geminiReply({ intent: 'create_task', items: [{ title: 'A' }, { title: 'B' }] }),
    });
    expect(await model.interpret(input)).toMatchObject({ type: 'create_batch' });
  });

  it.each([
    ['cota esgotada (429)', async () => geminiReply({ error: 'quota' }, 429)],
    ['rede fora', async () => Promise.reject(new Error('offline'))],
    ['texto que não é JSON', async () => new Response('{"steps":[]}')],
  ])('%s: indisponível', async (_n, fetch) => {
    expect(await createGeminiModel({ apiKey: 'k', fetch }).attempt(input)).toBeNull();
  });
});

describe('createModelChain', () => {
  const fixed = (r: ModelAttempt) => {
    const attempt = vi.fn(async () => r);
    return { attempt, interpret: async () => r?.intent ?? null };
  };

  it('usa a reserva só quando a principal está fora; "não entendi" não gasta a reserva', async () => {
    const backup = fixed({ intent: { type: 'undo' } });
    expect(await createModelChain([fixed(null), backup])?.interpret(input)).toEqual({
      type: 'undo',
    });
    const unsure = createModelChain([fixed({ intent: null }), backup]);
    expect(await unsure?.interpret(input)).toBeNull();
    expect(backup.attempt).toHaveBeenCalledTimes(1);
    expect(createModelChain([])).toBeNull();
  });

  it('com tempo total, cada modelo recebe só o que sobrou e, esgotado, os seguintes são pulados', async () => {
    vi.useFakeTimers();
    try {
      const slow = {
        attempt: vi.fn(async (_i: InterpretInput, o?: { timeoutMs?: number }) => {
          await new Promise((r) => setTimeout(r, o?.timeoutMs ?? 0));
          return null;
        }),
        interpret: async () => null,
      };
      const never = fixed({ intent: { type: 'undo' } });
      const chain = createModelChain([slow, never], { budgetMs: 30 });
      const pending = chain?.interpret(input);
      await vi.advanceTimersByTimeAsync(30);
      expect(await pending).toBeNull();
      expect(slow.attempt.mock.calls[0]?.[1]?.timeoutMs).toBe(30);
      expect(never.attempt).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('encadeia Groq, Gemini e Workers AI na ordem configurada', async () => {
    const groqFetch = vi.fn(async () => groqReply({ error: 'busy' }, 503));
    const geminiFetch = vi.fn(async () => geminiReply({ error: 'busy' }, 503));
    const aiRun = vi.fn(async () => ({
      choices: [{ message: { content: '{"intent":"undo"}' } }],
    }));
    const chain = createModelChain([
      createGroqModel({ apiKey: 'g', fetch: groqFetch }),
      createGeminiModel({ apiKey: 'm', fetch: geminiFetch }),
      createWorkersAiModel({ binding: { run: aiRun } }),
    ]);
    expect(await chain?.interpret(input)).toEqual({ type: 'undo' });
    expect(groqFetch).toHaveBeenCalledOnce();
    expect(geminiFetch).toHaveBeenCalledOnce();
    expect(aiRun).toHaveBeenCalledOnce();
  });
});
