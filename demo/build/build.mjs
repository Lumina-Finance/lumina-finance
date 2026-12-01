// Builds the browser demo into frontend/dist-demo, a folder of static files any host can serve
//
// The page is the app's own frontend, built in its demo mode. Beside it, under runtime/, go what its
// server needs to run in the visitor's browser: Python (Pyodide), the server's packages, the app's
// server code with the demo's stand-ins, and a database already set up and seeded. The database is
// made here by that same runtime, in Node, so the page loads one its own runtime made
//
// Run with `npm run build` in this folder, after `npm ci` here and in ../frontend. DEMO_DAY=YYYY-MM-DD
// sets the demo's today. Without it, the demo's today is the latest 15th on or before the day of the build
import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { loadPyodide } from 'pyodide'
import { findPureWheel, pyodidePackages, readLock, runtimePackages } from './python-packages.mjs'

const demoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(demoRoot, '..')
const frontendRoot = path.join(repoRoot, 'frontend')
const outRoot = path.join(frontendRoot, 'dist-demo')
const runtimeRoot = path.join(outRoot, 'runtime')
const require = createRequire(import.meta.url)
const pyodideRoot = path.dirname(require.resolve('pyodide/package.json'))

// Cloudflare Pages serves at most 20,000 files and 25 MiB a file
const MAX_FILES = 20_000
const MAX_FILE_BYTES = 25 * 1024 * 1024

// The address the server is built for. The page passes its own when it starts, and nothing saved in
// the database depends on it
const BUILD_ORIGIN = 'https://demo.invalid'

// The rate provider whose published rates the demo converts with, the one the app itself asks
const RATES_URL = 'https://api.frankfurter.dev/v2/rates'

// Pyodide's core files the page loads
const PYODIDE_FILES = ['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip']

const started = performance.now()
const log = (message) => console.log(`[${((performance.now() - started) / 1000).toFixed(1)} s] ${message}`)
const gaps = []

/**
 * The demo's today: DEMO_DAY, or the latest 15th on or before today, since the seed's data has a
 * studio charge and its refund on the 15th
 */
function pinnedDay() {
  if (process.env.DEMO_DAY) return process.env.DEMO_DAY
  const today = new Date()
  const year = today.getUTCFullYear()
  const month = today.getUTCMonth() - (today.getUTCDate() < 15 ? 1 : 0)
  return new Date(Date.UTC(year, month, 15)).toISOString().slice(0, 10)
}

/**
 * Moves this process's clock to midday UTC on the pinned day, ticking from there. PGlite's now() and
 * Python's clock both read it, so the database and the server agree on the day, as they do in the page
 */
function pinClock(day) {
  const RealDate = Date
  const realNow = RealDate.now.bind(RealDate)
  const offset = RealDate.parse(`${day}T12:00:00Z`) - realNow()
  globalThis.Date = class extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(realNow() + offset)
      else super(...args)
    }

    static now() {
      return realNow() + offset
    }
  }
}

/**
 * Downloads a file, failing when it doesn't match the SHA-256 given, since the page runs what the
 * build ships
 */
async function download(url, sha256) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  // A plain Uint8Array, since Pyodide refuses Node's Buffer
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (sha256 && createHash('sha256').update(bytes).digest('hex') !== sha256) {
    throw new Error(`${url} doesn't match the hash it was expected to have`)
  }
  return bytes
}

/**
 * Copies Pyodide and the compiled packages the server uses into runtime/pyodide, with a lock file
 * listing only those packages
 */
async function preparePyodide(uvLock) {
  const target = path.join(runtimeRoot, 'pyodide')
  await mkdir(target, { recursive: true })
  for (const file of PYODIDE_FILES) await copyFile(path.join(pyodideRoot, file), path.join(target, file))

  const version = JSON.parse(await readFile(path.join(pyodideRoot, 'package.json'), 'utf8')).version
  const lock = JSON.parse(await readFile(path.join(pyodideRoot, 'pyodide-lock.json'), 'utf8'))
  const chosen = pyodidePackages(lock, uvLock)
  for (const [, entry] of chosen) {
    const wheel = await download(`https://cdn.jsdelivr.net/pyodide/v${version}/full/${entry.file_name}`, entry.sha256)
    await writeFile(path.join(target, entry.file_name), wheel)
  }
  await writeFile(
    path.join(target, 'pyodide-lock.json'),
    JSON.stringify({ ...lock, packages: Object.fromEntries(chosen) }),
  )
  log(`Pyodide ${version} and ${chosen.size} of its packages`)
  return { target, chosen }
}

/**
 * Writes every file under a folder on disk into Pyodide's file system at the given place
 */
async function copyInto(pyodide, from, to, skip = () => false) {
  pyodide.FS.mkdirTree(to)
  for (const entry of await readdir(from, { withFileTypes: true })) {
    if (entry.name === '__pycache__' || entry.name.startsWith('.') || skip(entry.name)) continue
    const source = path.join(from, entry.name)
    if (entry.isDirectory()) await copyInto(pyodide, source, `${to}/${entry.name}`, skip)
    else pyodide.FS.writeFile(`${to}/${entry.name}`, await readFile(source))
  }
}

/**
 * The provider's published rates of every currency the app knows, against the euro, for each day from
 * start to end, saved as a list of days and each currency's rate on them
 */
async function fetchRates(currencies, start, end) {
  const days = new Set()
  const byCurrency = new Map(currencies.map((code) => [code, new Map()]))
  const query = new URLSearchParams({ base: 'EUR', quotes: currencies.join(','), from: start, to: end })
  const response = await fetch(`${RATES_URL}?${query}`)
  if (!response.ok) throw new Error(`The rate provider answered ${response.status}`)
  for (const { date, quote, rate } of await response.json()) {
    days.add(date)
    byCurrency.get(quote)?.set(date, rate)
  }
  const dates = [...days].sort()
  return {
    dates,
    rates: Object.fromEntries(
      [...byCurrency].filter(([, rates]) => rates.size).map(([code, rates]) => [code, dates.map((day) => rates.get(day) ?? null)]),
    ),
  }
}

async function checkLimits(root) {
  let count = 0
  const visit = async (folder) => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const file = path.join(folder, entry.name)
      if (entry.isDirectory()) {
        await visit(file)
        continue
      }
      count++
      const { size } = await stat(file)
      if (size > MAX_FILE_BYTES) throw new Error(`${path.relative(root, file)} is ${size} bytes, over the host's limit of 25 MiB`)
    }
  }
  await visit(root)
  if (count > MAX_FILES) throw new Error(`The demo has ${count} files, over the host's limit of ${MAX_FILES}`)
  return count
}

const day = pinnedDay()
pinClock(day)

// The release the demo shows in its navigation: APP_VERSION, as a release's image takes it, or the
// newest release tag the checkout holds
const appVersion =
  process.env.APP_VERSION ??
  (() => {
    try {
      return execFileSync('git', ['describe', '--tags', '--abbrev=0'], { cwd: repoRoot, encoding: 'utf8' }).trim()
    } catch {
      return ''
    }
  })()

// The page itself. Its build empties dist-demo first
execFileSync('npm', ['run', 'build:demo'], {
  cwd: frontendRoot,
  stdio: 'inherit',
  env: { ...process.env, VITE_APP_VERSION: appVersion },
})
log('page')

const lock = await readLock(path.join(repoRoot, 'backend', 'uv.lock'))
const { target: pyodideTarget, chosen } = await preparePyodide(lock)
const pglite = await PGlite.create()
const pyodide = await loadPyodide({ indexURL: `${pyodideTarget}/`, lockFileURL: path.join(pyodideTarget, 'pyodide-lock.json') })
await pyodide.loadPackage([...chosen.keys()], { messageCallback: () => {} })
log('Python')

// The lock's other packages as pure wheels, unpacked where the page unpacks them
const needed = runtimePackages(lock)
for (const [key, entry] of chosen) {
  const name = key.toLowerCase().replace(/[-_.]+/g, '-')
  const locked = needed.get(name)
  if (locked && locked !== entry.version) gaps.push(`${name} ${entry.version} from Pyodide, ${locked} in the lock`)
  needed.delete(name)
}
const SITE = '/demo-site'
pyodide.FS.mkdirTree(SITE)
for (const [name, version] of needed) {
  const wheel = await findPureWheel(lock.get(name))
  if (wheel.version !== version) gaps.push(`${name} ${wheel.version}, ${version} in the lock has no pure wheel`)
  pyodide.unpackArchive(await download(wheel.url, wheel.sha256), 'wheel', { extractDir: SITE })
}
log(`${needed.size} packages from PyPI`)

// The server: the app, the demo's stand-ins and seed, and two signing keys, made small since the
// demo's sessions guard nothing
await copyInto(pyodide, path.join(repoRoot, 'backend', 'app'), '/srv/app')
// The migrations sit beside the app, where its migration job looks for them, until the database is built
await copyInto(pyodide, path.join(repoRoot, 'backend', 'alembic'), '/srv/alembic')
await copyInto(pyodide, path.join(demoRoot, 'server'), '/srv', (name) => name === 'build_database.py')
pyodide.FS.writeFile('/srv/app_version.txt', appVersion)
pyodide.FS.mkdirTree('/build')
pyodide.FS.writeFile('/build/build_database.py', await readFile(path.join(demoRoot, 'server', 'build_database.py')))
pyodide.FS.writeFile('/build/seed_demo_data.py', await readFile(path.join(demoRoot, 'seed', 'seed_demo_data.py')))
pyodide.FS.mkdirTree('/srv/keys')
for (const name of ['access', 'refresh']) {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  pyodide.FS.writeFile(`/srv/keys/${name}_private.pem`, privateKey.export({ type: 'pkcs8', format: 'pem' }))
}

globalThis.demoDatabase = pglite
await pyodide.runPythonAsync(`
import sys
sys.path[:0] = ["${SITE}", "/srv", "/build"]
from js import demoDatabase
import runtime
runtime.install(demoDatabase)
`)

// The migrations run through the app's own job, and the job waits on them with asyncio.run. Pyodide
// can wait inside a call only through run_sync, and Node offers it from version 26
await pyodide.runPythonAsync(`
import asyncio
from pyodide.ffi import run_sync
asyncio.run = run_sync

import build_database
await build_database.build("${BUILD_ORIGIN}", "${day}")

import shutil
shutil.rmtree("/srv/alembic")
`)
log('database')

// Exchange rates for every day the data spans, from the earliest dated row the seed wrote. Read as
// the database's owner, since the server left the connection acting as the app's role
await pglite.query('RESET ROLE')
// Only the currencies the provider publishes, since it refuses a request naming any other
const published = new Set(
  JSON.parse(new TextDecoder().decode(await download(RATES_URL.replace(/rates$/, 'currencies')))).map((entry) => entry.iso_code),
)
const currencies = (await pglite.query('SELECT id FROM currencies ORDER BY id')).rows
  .map((row) => row.id)
  .filter((code) => published.has(code) && code !== 'EUR')
const earliest = (await pglite.query('SELECT min(dt)::text AS day FROM transactions')).rows[0].day
pyodide.FS.writeFile('/srv/rates.json', JSON.stringify(await fetchRates(currencies, earliest, day)))
log(`rates for ${currencies.length} currencies from ${earliest}`)

// Bytecode made now, so the page's imports don't compile anything. Checked against nothing, since the
// unpacked files keep no times
await pyodide.runPythonAsync(`
import compileall, py_compile, tarfile
for folder in ("${SITE}", "/srv"):
    compileall.compile_dir(folder, quiet=1, invalidation_mode=py_compile.PycInvalidationMode.UNCHECKED_HASH)
with tarfile.open("/build/python.tar.gz", "w:gz") as archive:
    archive.add("${SITE}", arcname=".")
with tarfile.open("/build/server.tar.gz", "w:gz") as archive:
    archive.add("/srv", arcname="srv")
    archive.add("/data/secrets", arcname="data/secrets")
`)
await writeFile(path.join(runtimeRoot, 'python.tar.gz'), pyodide.FS.readFile('/build/python.tar.gz'))
await writeFile(path.join(runtimeRoot, 'server.tar.gz'), pyodide.FS.readFile('/build/server.tar.gz'))
await writeFile(path.join(runtimeRoot, 'database.tar.gz'), Buffer.from(await (await pglite.dumpDataDir('gzip')).arrayBuffer()))

const files = {}
for (const name of ['python.tar.gz', 'server.tar.gz', 'database.tar.gz']) files[name] = (await stat(path.join(runtimeRoot, name))).size
await writeFile(
  path.join(runtimeRoot, 'manifest.json'),
  JSON.stringify({ day, pyodidePackages: [...chosen.keys()], files }, null, 2),
)
const count = await checkLimits(outRoot)
log(`${count} files in ${path.relative(repoRoot, outRoot)}`)
for (const gap of gaps) console.log(`Version gap: ${gap}`)
