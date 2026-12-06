const providers = {
  openai: {
    name: 'OpenAI',
    base: 'https://api.openai.com/v1',
    model: process.env.OPENAI_MODEL || 'gpt-4.1-mini',
    key: process.env.OPENAI_API_KEY,
  },
  ollama: {
    name: 'Ollama',
    base: process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434/v1',
    model: process.env.OLLAMA_MODEL || '',
    key: process.env.OLLAMA_API_KEY,
  },
  compatible: {
    name: 'Compatible API',
    base: process.env.COMPATIBLE_BASE_URL || 'http://127.0.0.1:1234/v1',
    model: process.env.COMPATIBLE_MODEL || '',
    key: process.env.COMPATIBLE_API_KEY,
    contextChars: Number(process.env.COMPATIBLE_CONTEXT_CHARS) || 0,
  },
};

export function status() {
  const preferred = process.env.ZORO_PROVIDER;
  return {
    defaultProvider: Object.hasOwn(providers, preferred) ? preferred : 'openai',
    providers: Object.fromEntries(Object.entries(providers).map(([id, config]) => [
      id, { model: config.model, configured: id !== 'openai' || Boolean(config.key) },
    ])),
    configured: Boolean(providers.openai.key),
    model: providers.openai.model,
  };
}

export function selectProvider(payload) {
  const id = payload.provider ?? status().defaultProvider;
  if (!Object.hasOwn(providers, id)) throw new Error('Choose a valid model provider.');
  const config = providers[id];
  const key = typeof payload.key === 'string' && payload.key.trim() ? payload.key.trim() : config.key;
  if (id === 'openai' && !key) throw new Error('Open Settings to connect your OpenAI API key, then retry.');
  const model = payload.model || config.model;
  if (typeof model !== 'string' || (model && !/^[\w.:/@-]{1,200}$/.test(model))) {
    throw new Error('Enter a valid model ID.');
  }
  return { ...config, id, key, model };
}

export async function upstream(provider, endpoint, body, cancellation) {
  const timeout = AbortSignal.timeout(body ? (provider.id === 'openai' ? 55_000 : 180_000) : 7_000);
  const response = await fetch(provider.base.replace(/\/+$/, '') + endpoint, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(provider.key ? { Authorization: 'Bearer ' + provider.key } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    redirect: 'error',
    signal: cancellation ? AbortSignal.any([timeout, cancellation]) : timeout,
  }).catch(() => {
    throw new Error(provider.id === 'openai' ? 'Could not reach OpenAI. Try again.' :
      'Could not reach ' + provider.name + '. Check that the model server is running where Zoro can reach it.');
  });

  if (response.ok) return body?.stream ? response : response.json();
  if ([400, 413, 422].includes(response.status)) {
    const detail = await response.json().catch(() => null);
    const failure = detail?.error ?? detail;
    if (typeof failure?.message === 'string' && (
        /context.*(?:length|window|size)|exceeds.*(?:maximum|token limit)/i.test(failure.message) ||
        /context.*(?:length|size)/i.test(failure.code || failure.type || ''))) {
      const error = new Error('The selected model cannot fit this much context. Send a shorter message or use a model with a larger context window.');
      error.code = 'CONTEXT_LIMIT';
      error.contextSize = Number(failure.n_ctx);
      error.promptTokens = Number(failure.n_prompt_tokens);
      throw error;
    }
  }
  const errors = {
    400: 'The provider rejected the request. Check the model and its tool support.',
    401: 'The provider rejected the API key.',
    403: 'The provider denied access. Check the key and model permissions.',
    404: 'The model or endpoint was not found. Check the model ID and API base URL.',
    429: 'The provider returned a rate or quota limit.',
  };
  throw new Error(errors[response.status] || provider.name + ' could not complete the request.');
}

export function saveNote(call, notes) {
  try {
    const { title, body } = JSON.parse(call.arguments);
    if (call.name === 'save_note' && typeof title === 'string' && title.trim()
        && typeof body === 'string' && body.trim()) {
      notes.push({ title: title.trim().slice(0, 120), body: body.trim().slice(0, 20_000) });
      return 'Note queued for browser storage.';
    }
  } catch {
    // Return a tool error so the model can correct malformed arguments.
  }
  return 'Could not save this note. Supply a title and body.';
}

export async function compatibleChat(provider, messages, instructions, tool, cancellation) {
  const input = [{ role: 'system', content: instructions }, ...messages];
  const notes = [];
  for (let step = 0; step < 4; step++) {
    const allowTool = Boolean(tool && step < 3);
    const result = await upstream(provider, '/chat/completions', {
      model: provider.model,
      messages: input,
      stream: false,
      max_tokens: 1200,
      ...(allowTool ? { tools: [{ type: 'function', function: tool }] } : {}),
    }, cancellation);
    const answer = result.choices?.[0]?.message;
    if (!answer) break;
    if (allowTool && answer.tool_calls?.length) {
      const calls = answer.tool_calls;
      input.push({ role: 'assistant', content: answer.content ?? '', tool_calls: calls });
      for (const call of calls) {
        input.push({ role: 'tool', tool_call_id: call.id, content: saveNote(call.function, notes) });
      }
      continue;
    }
    const reply = (answer.content || answer.refusal || '').trim();
    if (reply) return { reply, notes };
    break;
  }
  throw new Error('The model returned no final text. Try again or select a different model.');
}
