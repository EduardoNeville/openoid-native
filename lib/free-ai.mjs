// Credential-free AI endpoints. Two rules keep this honest:
//   1. A keyless *model* endpoint is not a free beaten path to GPT-4; it generates
//      with whatever open model the host serves.
//   2. Image generation returns the URL plus a verification record of the bytes we
//      actually received, rather than pretending a JSON API returned an image.
import { fetchDoc, ToolError, REQUEST_BUDGET_MS } from './tools.mjs';

const base = { additionalProperties: false };

// Keep the prompt as written: stripping non-ASCII turned "日本語 café naïve" into
// "caf na ve" and made an emoji prompt silently empty. Only trim, collapse
// whitespace and bound the length; the URL encoder handles the rest.
const clean = (s) => String(s).replace(/\s+/g, ' ').trim().slice(0, 500);

export const AI_PROVIDERS = [
  { id: 'pollinations', name: 'Pollinations', description: 'Open, keyless text-to-image generation served by Pollinations. No account and no key; prompts are public.', url: 'https://pollinations.ai', docs_url: 'https://github.com/pollinations/pollinations' },
  { id: 'openrouter-models', name: 'OpenRouter Models', description: 'Live catalogue of models on OpenRouter with context length, modality and per-token pricing. Keyless.', url: 'https://openrouter.ai', docs_url: 'https://openrouter.ai/docs' },
];

export const AI_ENDPOINTS = [
  {
    id: 'pollinations--image', provider: 'pollinations', name: 'Generate Image', description: 'Text-to-image from a prompt, returning the image URL and the byte count that was actually served.', price_micros: 0, category: 'ai', tags: ['free', 'no-markup', 'image'],
    handler: 'pollinations--image',
    input: {
      ...base,
      type: 'object',
      required: ['prompt'],
      properties: {
        prompt: { type: 'string', example: 'a red cube on white', description: 'What to draw; prompts are public' },
        width: { type: 'integer', minimum: 128, maximum: 1024, default: 512 },
        height: { type: 'integer', minimum: 128, maximum: 1024, default: 512 },
        model: { type: 'string', example: 'flux', description: 'Model name served by Pollinations, e.g. flux or turbo' },
      },
    },
  },
  {
    id: 'openrouter-models--list', provider: 'openrouter-models', name: 'Model Catalogue', description: 'Every model on OpenRouter with context window, modality and per-token price, optionally only free ones.', price_micros: 0, category: 'ai', tags: ['free', 'no-markup', 'models'],
    handler: 'openrouter-models--list',
    input: {
      ...base,
      type: 'object',
      properties: {
        free_only: { type: 'boolean', default: true, description: 'Return only models priced at zero' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
      },
    },
  },
];

export const AI_HANDLERS = {
  async 'pollinations--image'({ prompt, width = 512, height = 512, model }) {
    if (!String(prompt).trim()) throw new ToolError('invalid_input', 'prompt must contain at least one visible character');
    const w = Math.min(1024, Math.max(128, Number(width)));
    const h = Math.min(1024, Math.max(128, Number(height)));
    const m = model ? `&model=${encodeURIComponent(String(model).slice(0, 40))}` : '';
    const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(clean(prompt))}?width=${w}&height=${h}&nologo=true${m}`;

    // Fetch once so the caller learns whether the prompt actually produced an
    // image, how big it was and how long it took — not just a URL that may 500.
    const started = Date.now();
    const doc = await fetchDoc(url, { accept: 'image/*', timeoutMs: REQUEST_BUDGET_MS, maxBytes: 4_000_000 });
    if (!/^image\//.test(doc.contentType || '')) {
      throw new ToolError('upstream_invalid', `expected an image, got ${doc.contentType || 'unknown'}`);
    }
    return {
      prompt: clean(prompt),
      url,
      image: { content_type: doc.contentType, bytes: doc.bytes, elapsed_ms: Date.now() - started, width: w, height: h },
      note: 'Pollinations serves this image at the URL above; prompts and images are public.',
    };
  },

  async 'openrouter-models--list'({ free_only = true, limit = 20 }) {
    const doc = await fetchDoc('https://openrouter.ai/api/v1/models', { accept: 'application/json', timeoutMs: REQUEST_BUDGET_MS, maxBytes: 4_000_000 });
    let parsed;
    try {
      parsed = JSON.parse(doc.text);
    } catch {
      throw new ToolError('upstream_invalid', 'OpenRouter returned a non-JSON body');
    }
    const all = parsed.data || [];
    const isFree = (m) => {
      const p = m.pricing || {};
      return Number(p.prompt ?? 1) === 0 && Number(p.completion ?? 1) === 0;
    };
    const rows = (free_only ? all.filter(isFree) : all).slice(0, Math.min(50, Math.max(1, Number(limit))));
    return {
      total_models: all.length,
      free_models: all.filter(isFree).length,
      models: rows.map((m) => ({
        id: m.id,
        name: m.name,
        context_length: m.context_length,
        modality: m.architecture?.modality || null,
        pricing: m.pricing ? { prompt: m.pricing.prompt, completion: m.pricing.completion } : null,
      })),
    };
  },
};
