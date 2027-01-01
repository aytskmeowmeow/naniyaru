import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import { localPlugin } from './scripts/eslint-plugin-local.mjs';

const DOM_GENERIC_QUERY_MESSAGE =
  'querySelector / querySelectorAll / closest に型引数を渡すことは禁止です。' +
  'ジェネリック型引数は実行時に検証されず as キャストと同等のため、' +
  "型引数なしで取得して instanceof HTMLElement 等の型ガードで絞り込んでください（例: const el = root.querySelector('button'); if (el instanceof HTMLButtonElement) ...）。" +
  '(規約: ts-type-safety)';

export default tseslint.config(
  { ignores: ['node_modules', 'out', 'dist'] },
  {
    plugins: { local: localPlugin },
    // 後続ブロックで別の processor を指定すると、その対象ファイルでは自己抑制対策が上書きされる
    processor: 'local/preserve-disable-description',
    rules: {
      'local/require-disable-description': 'error',
    },
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}', 'tests/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-assertions': ['error', { assertionStyle: 'never' }],
      '@typescript-eslint/ban-ts-comment': 'error',
      '@typescript-eslint/explicit-function-return-type': ['error', { allowExpressions: true }],
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'CallExpression[callee.property.name=/^(querySelector|querySelectorAll|closest)$/][typeArguments.params.length>0]',
          message: DOM_GENERIC_QUERY_MESSAGE,
        },
      ],
    },
  },
  {
    files: [
      'src/main/**/*.ts',
      'src/preload/**/*.ts',
      'src/cli/**/*.ts',
      'tests/**/*.ts',
      'scripts/**/*.mjs',
      '*.config.{ts,mjs}',
    ],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['src/renderer/**/*.{ts,tsx}'],
    languageOptions: { globals: globals.browser },
    plugins: { 'react-hooks': reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
  prettier,
);
