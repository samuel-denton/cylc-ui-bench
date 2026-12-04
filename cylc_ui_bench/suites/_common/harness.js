// Shared harness for benchmark suites run with vitest inside a cylc-ui worktree.
//
// A suite's spec calls defineBench() with a setup function returning its
// scenarios. Each scenario is one of:
//   { fn, beforeAll?, beforeEach?, afterEach?, afterAll? }  timed (ms), see timed()
//   { measure: async () => number, unit, iterations? }      a measured value, e.g. bytes,
//                                                           repeated at most `iterations` times
//   { skip: 'reason' }                                      not applicable to this ref
// Add `ratio: false` to a scenario whose values aren't meaningful as ratios
// between refs (e.g. ones that are normally ~0).
// Setup should import cylc-ui code dynamically (see tryImport), so a ref that
// lacks it skips the affected scenarios rather than failing the whole suite.
//
// Configured by the runner via env vars; results are appended to $BENCH_OUT as
// one JSON line: {"meta": {...}, "results": [...]}.
import { reactive, version as vueVersion } from 'vue'

// loaded at runtime, as some refs' vite configs treat node: imports in
// browser-like test environments (e.g. jsdom) as unavailable
const { appendFileSync, readFileSync } = process.getBuiltinModule('node:fs')

export const envNumber = (name, dflt) => Number(process.env[name] ?? dflt)

export const ITERATIONS = envNumber('BENCH_ITERATIONS', 20)
const ONLY = process.env.BENCH_ONLY ? new RegExp(process.env.BENCH_ONLY) : null

/** Synthetic workflow size, from the run's scale (see workflow.js). */
export function workflowParams () {
  return {
    cycles: envNumber('BENCH_CYCLES', 10),
    tasksPerCycle: envNumber('BENCH_TASKS', 500),
    jobsPerTask: envNumber('BENCH_JOBS', 2),
    familyDepth: envNumber('BENCH_FAMILY_DEPTH', 2),
    familyBreadth: envNumber('BENCH_FAMILY_BREADTH', 5),
  }
}

/** Import a module, or return null if it doesn't exist in this ref. */
export async function tryImport (load) {
  try {
    return await load()
  } catch {
    return null
  }
}

/** Collect garbage now (if node has --expose-gc) so it doesn't land in a timed run. */
export function gc () {
  globalThis.gc?.()
}

function vueBuild () {
  // the dev build warns about non-object values, the prod build doesn't
  const warn = console.warn
  let warned = false
  console.warn = () => { warned = true }
  reactive(1)
  console.warn = warn
  return warned ? 'dev' : 'prod'
}

/** The DOM implementation tests run with, from the ref's vitest config. */
function environment () {
  if (typeof window === 'undefined') return 'node'
  const agent = globalThis.navigator?.userAgent ?? ''
  if (agent.includes('HappyDOM')) return 'happy-dom'
  if (agent.includes('jsdom')) return 'jsdom'
  return 'other'
}

// versions of packages that affect results, which differ between refs when
// they have their own node_modules
const PACKAGES = ['vue', 'vuex', 'vuetify', 'vitest', 'happy-dom', 'jsdom', '@hpcc-js/wasm']

function packageVersions () {
  const versions = {}
  for (const name of PACKAGES) {
    try {
      const pkg = JSON.parse(readFileSync(`${process.cwd()}/node_modules/${name}/package.json`, 'utf8'))
      versions[name] = pkg.version
    } catch {
      // not installed in this ref
    }
  }
  return versions
}

function stats (values) {
  const sorted = [...values].sort((a, b) => a - b)
  const n = sorted.length
  const at = (q) => sorted[Math.min(n - 1, Math.ceil(q * n) - 1)]
  const mean = sorted.reduce((a, b) => a + b, 0) / n
  const sd = n > 1 ? Math.sqrt(sorted.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0
  const p50 = n % 2 ? sorted[n >> 1] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2
  return {
    samples: n,
    mean,
    p50,
    p75: at(0.75),
    p99: at(0.99),
    min: sorted[0],
    max: sorted[n - 1],
    rme: mean ? (1.96 * sd / Math.sqrt(n) / Math.abs(mean)) * 100 : 0,
  }
}

const WARMUP = Math.min(3, ITERATIONS)

// monotonic milliseconds from Node itself, as test environments (e.g.
// happy-dom, jsdom) may replace `performance`
const now = () => Number(process.hrtime.bigint()) / 1e6

const errorText = (err) => String(err?.stack ?? err)

/**
 * Time a scenario: beforeAll, then for each of the warm-up and timed
 * iterations beforeEach, collect garbage, time fn, afterEach; then afterAll.
 *
 * This deliberately doesn't use a benchmarking library: one from the ref's
 * node_modules would differ between refs, in its API and in how it measures.
 */
async function timed (scenario) {
  const samples = []
  try {
    await scenario.beforeAll?.()
    for (let i = 0; i < WARMUP + ITERATIONS; i++) {
      await scenario.beforeEach?.()
      // collect setup garbage now rather than during the timed run
      gc()
      const start = now()
      const ret = scenario.fn()
      if (ret && typeof ret.then === 'function') await ret
      const elapsed = now() - start
      await scenario.afterEach?.()
      if (i >= WARMUP) samples.push(elapsed)
    }
  } catch (err) {
    try {
      await scenario.afterAll?.()
    } catch {
      // report the original error
    }
    return { state: 'errored', error: errorText(err) }
  }
  try {
    await scenario.afterAll?.()
  } catch (err) {
    return { state: 'errored', error: errorText(err) }
  }
  return { state: 'completed', ...stats(samples) }
}

async function measured (scenario) {
  try {
    const values = []
    const iterations = Math.min(scenario.iterations ?? ITERATIONS, ITERATIONS)
    for (let i = 0; i < iterations; i++) values.push(await scenario.measure())
    return { state: 'completed', ...stats(values) }
  } catch (err) {
    return { state: 'errored', error: errorText(err) }
  }
}

function fmt (value, unit) {
  if (value === undefined) return ''
  if (unit === 'bytes') return `${(value / 1024 / 1024).toFixed(2)} MiB`
  return `${value.toFixed(2)} ${unit}`
}

/**
 * Register a vitest test that runs a suite's scenarios and records the results.
 *
 * setup() returns { scenarios, params?, counts?, info? }: params and counts
 * describe the workload, and info anything else worth recording; all go in
 * the results' meta.
 */
export function defineBench (suite, setup) {
  it(`${suite} benchmarks`, async () => {
    const { scenarios, params = null, counts = null, info = null } = await setup()
    const results = []
    for (const [name, scenario] of Object.entries(scenarios)) {
      if (ONLY && !ONLY.test(name)) continue
      const unit = scenario.unit ?? 'ms'
      let result
      if (scenario.skip) {
        result = { state: 'skipped', reason: scenario.skip }
      } else if (scenario.measure) {
        result = await measured(scenario)
      } else {
        result = await timed(scenario)
      }
      results.push({ name, unit, ...(scenario.ratio === false && { ratio: false }), ...result })
    }

    console.table(Object.fromEntries(results.map((r) => [r.name, {
      state: r.state,
      samples: r.samples,
      mean: fmt(r.mean, r.unit),
      p50: fmt(r.p50, r.unit),
      min: fmt(r.min, r.unit),
      max: fmt(r.max, r.unit),
      'rme (%)': r.rme === undefined ? '' : +r.rme.toFixed(1),
    }])))
    for (const r of results) {
      if (r.error) console.error(`${r.name}: ${r.error}`)
      if (r.reason) console.log(`${r.name}: skipped (${r.reason})`)
    }

    if (process.env.BENCH_OUT) {
      const meta = {
        suite,
        label: process.env.BENCH_LABEL ?? null,
        // name, ref, sha, commitDate, commitSubject
        ...JSON.parse(process.env.BENCH_REF_INFO ?? '{}'),
        session: process.env.BENCH_SESSION ? Number(process.env.BENCH_SESSION) : null,
        round: process.env.BENCH_ROUND ? Number(process.env.BENCH_ROUND) : null,
        date: new Date().toISOString(),
        node: process.version,
        vue: vueVersion,
        vueBuild: vueBuild(),
        gc: typeof globalThis.gc === 'function',
        environment: environment(),
        packages: packageVersions(),
        iterations: ITERATIONS,
        scaleName: process.env.BENCH_SCALE ?? null,
        scale: params,
        counts,
        info,
      }
      appendFileSync(process.env.BENCH_OUT, JSON.stringify({ meta, results }) + '\n')
    }
    expect(results.filter((r) => !['completed', 'skipped'].includes(r.state))).toEqual([])
  }, 24 * 60 * 60 * 1000)
}
