// One place that aggregates every credential-free cluster module, so adding a
// new cluster (free-social.mjs, free-finance.mjs, …) is a two-line change here
// and nothing else in the codebase needs to know about it.
import { FREE_PROVIDERS, FREE_ENDPOINTS, FREE_HANDLERS } from './free.mjs';
import { SOCIAL_PROVIDERS, SOCIAL_ENDPOINTS, SOCIAL_HANDLERS } from './free-social.mjs';
import { DATA_PROVIDERS, DATA_ENDPOINTS, DATA_HANDLERS } from './free-data.mjs';
import { AI_PROVIDERS, AI_ENDPOINTS, AI_HANDLERS } from './free-ai.mjs';

// Modules declare `input`; database rows and every consumer expect `input_schema`.
// Exposing both keeps the declaration and the contract from drifting apart, which
// silently made validateInput() receive undefined and accept any input at all.
const withSchema = (list) => list.map((e) => ({ ...e, input_schema: e.input }));

export const ALL_FREE_PROVIDERS = [...FREE_PROVIDERS, ...SOCIAL_PROVIDERS, ...DATA_PROVIDERS, ...AI_PROVIDERS];
export const ALL_FREE_ENDPOINTS = withSchema([...FREE_ENDPOINTS, ...SOCIAL_ENDPOINTS, ...DATA_ENDPOINTS, ...AI_ENDPOINTS]);
export const ALL_FREE_HANDLERS = { ...FREE_HANDLERS, ...SOCIAL_HANDLERS, ...DATA_HANDLERS, ...AI_HANDLERS };
