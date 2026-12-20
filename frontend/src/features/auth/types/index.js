// Runtime bridge: types live in index.ts (vite resolves .js first).
// The previous JSDoc version exported an object referencing undefined
// identifiers, which threw ReferenceError on import.
export * from './index.ts';
