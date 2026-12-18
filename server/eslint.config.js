const rules = {
  'no-undef': 'error', 'no-unused-vars': 'error', 'no-const-assign': 'error', 'no-dupe-keys': 'error',
  'no-dupe-args': 'error', 'no-unreachable': 'error', 'no-redeclare': 'error', 'no-self-assign': 'error',
  'no-fallthrough': 'error', 'no-cond-assign': 'error', 'no-empty': 'error', 'no-unsafe-finally': 'error',
  'no-implied-eval': 'error', 'no-eval': 'error', 'no-promise-executor-return': 'error', 'no-var': 'error',
  'prefer-const': 'error', eqeqeq: 'error', 'valid-typeof': 'error', 'constructor-super': 'error',
  'no-this-before-super': 'error', 'no-unused-private-class-members': 'error',
};
const names = (list) => Object.fromEntries(list.split(' ').map((n) => [n, 'readonly']));
const common = 'console setTimeout clearTimeout setInterval clearInterval fetch AbortController AbortSignal URL performance';

export default [
  { files: ['**/*.js', '**/*.mjs'], ignores: ['src/web/public/**'], languageOptions: { globals: names(`${common} process Buffer`) }, rules },
  { files: ['src/web/public/**/*.js'], languageOptions: { globals: names(`${common} document localStorage matchMedia`) }, rules },
];
