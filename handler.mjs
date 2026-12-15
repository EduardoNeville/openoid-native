import { HANDLERS as TOOL_HANDLERS } from './lib/tools.mjs';
import { ALL_FREE_HANDLERS } from './lib/free-registry.mjs';
import { PROVIDERS, ENDPOINTS } from './lib/catalog.mjs';
export { PROVIDERS, ENDPOINTS };
export const HANDLERS = { ...TOOL_HANDLERS, ...ALL_FREE_HANDLERS };
