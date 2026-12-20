import { builtinModules } from 'node:module';
import path from 'node:path';
import { defineConfig } from 'vite';

const NODE_BUILTINS = new Set<string>([
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`),
]);

export default defineConfig({
  build: {
    outDir: path.resolve(__dirname, 'out/cli'),
    emptyOutDir: true,
    ssr: path.resolve(__dirname, 'src/cli/index.ts'),
    target: 'node22',
    minify: false,
    rollupOptions: {
      external: (id: string): boolean => id === 'better-sqlite3' || NODE_BUILTINS.has(id),
      output: {
        format: 'cjs',
        entryFileNames: 'index.js',
      },
    },
  },
});
