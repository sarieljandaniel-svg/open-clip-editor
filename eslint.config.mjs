// ESLint here catches bugs, not style: the codebase keeps its own compact formatting,
// so no formatting rules are enabled. TypeScript (.tsx) is checked by `tsc` in `npm run build`
// because typescript-eslint does not support TypeScript 7 yet.
import js from '@eslint/js';
import globals from 'globals';

export default [
  {ignores: ['node_modules/**', 'web/dist/**', '.cache/**', '.venv/**', 'work/**', 'data/**', '**/*.ts', '**/*.tsx']},
  js.configs.recommended,
  {
    files: ['**/*.{js,mjs}'],
    languageOptions: {ecmaVersion: 'latest', sourceType: 'module', globals: {...globals.node}},
    linterOptions: {reportUnusedDisableDirectives: 'error'},
    rules: {
      // Deliberate patterns in this codebase, not bugs:
      'no-empty': ['error', {allowEmptyCatch: true}], // best-effort cleanup: try{...}catch{}
      'no-useless-escape': 'off', // style only
      'no-control-regex': 'off', // sanitizers strip control characters on purpose
      'no-promise-executor-return': 'off', // `new Promise(r => setTimeout(r, ms))` is the sleep idiom used throughout
      'preserve-caught-error': 'off', // errors are rethrown as plain-language messages for the UI on purpose
      'no-useless-assignment': 'off', // flags harmless `let x = []; try { x = ... }` defaults
      // Bug catchers worth tightening beyond "recommended":
      'no-unused-vars': ['error', {args: 'none', caughtErrors: 'none', varsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_', ignoreRestSiblings: true}],
      'no-unreachable-loop': 'error',
      'no-self-compare': 'error',
      'no-template-curly-in-string': 'error',
      'require-atomic-updates': 'off', // too noisy for sequential job code
    },
  },
  {files: ['web/src/**/*.{js,mjs}'], languageOptions: {globals: {...globals.browser}}},
  {files: ['tests/**/*.mjs', 'scripts/make-*.mjs', 'scripts/smoke-*.mjs'], languageOptions: {globals: {...globals.node, ...globals.browser}}},
];
