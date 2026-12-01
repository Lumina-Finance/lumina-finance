// Works out which Python packages the demo's server needs and where each comes from
//
// The server's packages and their versions come from backend/uv.lock, so the demo runs what the app
// runs. A package with compiled code can only come from Pyodide's own builds, and those may be older
// than the lock's. Those are named in PYODIDE_PACKAGES, and every gap between the two versions is reported.
// Every other package is the lock's own version, as a pure Python wheel from PyPI, checked against
// the lock's hash. A package with no pure wheel at the lock's version takes the newest final release
// before it that has one, checked against PyPI's hash and also reported
import { readFile } from 'node:fs/promises'

// Packages with compiled code, built by Pyodide for the browser. Their own dependencies come from
// Pyodide too, so its builds match each other
export const PYODIDE_PACKAGES = ['pydantic', 'cryptography', 'argon2-cffi', 'asyncpg', 'markupsafe']

// Packages the server runs without: greenlet is replaced by a stand-in, and the backend is the app
const LEFT_OUT = new Set(['greenlet', 'lumina-backend'])

const normalise = (name) => name.toLowerCase().replace(/[-_.]+/g, '-')

/**
 * Reads uv.lock's packages, each with its version, its dependencies and its extras' dependencies
 */
export async function readLock(path) {
  const text = await readFile(path, 'utf8')
  const packages = new Map()
  for (const block of text.split(/^\[\[package\]\]$/m).slice(1)) {
    const name = normalise(block.match(/^name = "([^"]+)"/m)[1])
    const version = block.match(/^version = "([^"]+)"/m)?.[1]
    const listed = (section) =>
      [...(section ?? '').matchAll(/\{ name = "([^"]+)"(?:, extra = \[([^\]]*)\])?/g)].map((found) => ({
        name: normalise(found[1]),
        extras: (found[2] ?? '').match(/"[^"]+"/g)?.map((extra) => extra.slice(1, -1)) ?? [],
      }))
    const dependencies = listed(block.match(/^dependencies = \[\n([\s\S]*?)^\]/m)?.[1])
    const extras = new Map()
    const optional = block.match(/^\[package\.optional-dependencies\]\n([\s\S]*?)(?:^\[|$(?![\s\S]))/m)?.[1] ?? ''
    for (const found of optional.matchAll(/^([\w-]+) = \[\n([\s\S]*?)^\]/gm)) extras.set(found[1], listed(found[2]))
    // The pure wheel the lock names for this version, with the hash it locks
    const pureWheel = block.match(/\{ url = "([^"]+-none-any\.whl)", hash = "sha256:([0-9a-f]+)"/)
    const wheel = pureWheel && { url: pureWheel[1], sha256: pureWheel[2] }
    packages.set(name, { name, version, dependencies, extras, wheel })
  }
  return packages
}

/**
 * The backend's packages at run time, with the versions the lock gives them
 */
export function runtimePackages(lock) {
  const needed = new Map()
  const visit = ({ name, extras }) => {
    const entry = lock.get(name)
    if (!entry) throw new Error(`backend/uv.lock names ${name} but doesn't lock it`)
    if (!needed.has(name)) {
      needed.set(name, entry.version)
      for (const dependency of entry.dependencies) visit(dependency)
    }
    for (const extra of extras) for (const dependency of entry.extras.get(extra) ?? []) visit(dependency)
  }
  visit({ name: 'lumina-backend', extras: [] })
  for (const name of LEFT_OUT) needed.delete(name)
  return needed
}

/**
 * Pyodide's packages the server loads: the chosen ones and everything they depend on, from Pyodide's lock
 */
export function pyodidePackages(pyodideLock, uvLock) {
  // The lock's names and the names its packages depend on can spell a name differently, such as
  // pydantic-core and pydantic_core
  const byName = new Map(Object.entries(pyodideLock.packages).map(([key, entry]) => [normalise(key), [key, entry]]))

  // A pure Python dependency the backend locks too comes from PyPI at the lock's version, since an
  // older one from Pyodide can lack what the backend's other packages use
  const fromPyPI = (name) => {
    const entry = byName.get(normalise(name))?.[1]
    return uvLock.has(normalise(name)) && entry?.file_name.endsWith('-none-any.whl')
  }

  const chosen = new Map()
  const visit = (name) => {
    const found = byName.get(normalise(name))
    if (!found) throw new Error(`This release of Pyodide has no package ${name}`)
    const [key, entry] = found
    if (chosen.has(key)) return
    chosen.set(key, { ...entry, depends: entry.depends.filter((dependency) => !fromPyPI(dependency)) })
    for (const dependency of chosen.get(key).depends) visit(dependency)
  }
  for (const name of PYODIDE_PACKAGES) visit(name)
  return chosen
}

/**
 * The pure wheel of a package: the lock's own, with the hash the lock gives it, or when the lock's
 * version has none, the one of the newest earlier final release with one, with the hash PyPI gives
 * it. Yanked releases and pre-releases are left out
 *
 * @param locked - The package's entry in uv.lock
 * @returns The wheel's address, its SHA-256 and the version it is
 */
export async function findPureWheel(locked) {
  const { name, version } = locked
  if (locked.wheel) return { ...locked.wheel, version }

  const all = await fetchJson(`https://pypi.org/pypi/${name}/json`)
  const isFinal = (release) => /^\d+(\.\d+)*$/.test(release)
  const pureWheel = (files) => files.find((file) => file.filename.endsWith('-none-any.whl') && !file.yanked)
  const earlier = Object.entries(all.releases)
    .filter(([release, files]) => isFinal(release) && compareVersions(release, version) < 0 && pureWheel(files))
    .sort(([a], [b]) => compareVersions(b, a))
  if (!earlier.length) throw new Error(`${name} has no pure Python wheel at ${version} or before, so the page can't load it`)
  const [release, files] = earlier[0]
  const found = pureWheel(files)
  return { url: found.url, sha256: found.digests.sha256, version: release }
}

async function fetchJson(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  return response.json()
}

/**
 * Orders two release numbers, comparing their numeric parts and ignoring pre-release letters
 */
export function compareVersions(a, b) {
  const parts = (version) => version.split(/[.+-]/).map((part) => parseInt(part, 10) || 0)
  const left = parts(a)
  const right = parts(b)
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference) return difference
  }
  return 0
}
