import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['dist/**', 'coverage/**'] },
  {
    ...js.configs.recommended,
    files: ['**/*.{js,jsx,mjs}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
  },
  { files: ['src/**/*.{js,jsx}'], languageOptions: { globals: globals.browser } },
  { files: ['*.{js,mjs}', 'test/**/*.{js,mjs}'], languageOptions: { globals: globals.nodeBuiltin } },
  {
    files: ['**/*.jsx'],
    // Core ESLint doesn't count a JSX tag as a reference to its component.
    rules: { 'no-unused-vars': ['error', { varsIgnorePattern: '^[A-Z]', args: 'after-used', caughtErrors: 'none' }] },
  },
];
