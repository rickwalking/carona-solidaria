import { defineConfig } from 'orval';

const input = '../contract/openapi.json';

/** Run by `make contract`. The output is never edited by hand (CLAUDE.md rule 5). */
export default defineConfig({
  client: {
    input,
    output: {
      mode: 'tags-split',
      target: 'src/api/generated/endpoints',
      schemas: 'src/api/generated/model',
      client: 'react-query',
      httpClient: 'fetch',
      clean: true,
      formatter: 'prettier',
      mock: { generators: [{ type: 'msw' }, { type: 'faker' }] },
      override: {
        mutator: { path: 'src/api/client.ts', name: 'apiFetch' },
        fetch: { includeHttpResponseReturnType: false },
      },
    },
  },
  zod: {
    input,
    output: {
      mode: 'tags-split',
      target: 'src/api/generated/zod',
      client: 'zod',
      fileExtension: '.zod.ts',
      clean: true,
      formatter: 'prettier',
    },
  },
});
