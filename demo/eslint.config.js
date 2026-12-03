// The demo's page by the frontend's lint rules for every file, run with the ESLint the frontend
// installs. The frontend's rules for its own src folders don't reach the page. The demo's Python is
// linted by ruff, and its browser checks are type-checked only
import appConfig from '../frontend/eslint.config.js'

// An entry holding only ignores leaves those files out of every check
export default [...appConfig, { ignores: ['dist', 'node_modules', 'build', 'e2e', 'server', 'seed', '*.config.*'] }]
