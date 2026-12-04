import { computed, onUnmounted, ref, watch } from 'vue'
import { ACTIVE, fmtDate, get, post } from '../api.js'

export default {
  name: 'RunDetail',
  props: {
    runId: { type: String, required: true },
  },
  emits: ['changed', 'retest'],
  setup (props, { emit }) {
    const run = ref(null)
    const error = ref(null)
    const stopping = ref(false)
    let timer = null

    const active = computed(() => ACTIVE.includes(run.value?.state))
    const hasNodeModules = computed(() => run.value?.key?.some((e) => e.node_modules))
    // reload the report whenever another suite run finishes
    const reportURL = computed(() => `/api/runs/${encodeURIComponent(props.runId)}/report?v=${run.value?.done ?? 0}`)

    async function load () {
      try {
        run.value = await get(`/api/runs/${encodeURIComponent(props.runId)}`)
        error.value = null
      } catch (err) {
        error.value = err.message
      }
      clearTimeout(timer)
      if (!run.value || active.value) timer = setTimeout(load, 3000)
    }

    async function stop () {
      if (!confirm(`Stop run ${props.runId}?`)) return
      stopping.value = true
      try {
        await post(`/api/runs/${encodeURIComponent(props.runId)}/stop`)
        await load()
      } catch (err) {
        error.value = err.message
      } finally {
        stopping.value = false
      }
    }

    // a new run's settings, with refs pinned to the commits this run tested,
    // aliased with the names they had (unless that was just their position)
    function retest () {
      const r = run.value
      const draft = {
        from: r.id,
        refs: r.key.map((e, i) => ({
          ref: e.sha ? e.sha.slice(0, 12) : e.ref,
          alias: e.alias || (e.name === `ref${i + 1}` ? '' : e.name),
        })),
        suites: r.suites,
      }
      if (!r.legacy) {
        Object.assign(draft, {
          scales: (r.requested_scales ?? []).join(' '),
          rounds: r.rounds,
          iterations: r.iterations,
          sessions: r.sessions,
          delay: r.delay,
          only: r.only ?? '',
          fetch: r.fetch,
          install: r.install,
        })
      }
      emit('retest', draft)
    }

    watch(() => run.value?.state, (state, old) => { if (old && state !== old) emit('changed') })
    load()
    onUnmounted(() => clearTimeout(timer))

    return { run, error, stopping, active, hasNodeModules, reportURL, stop, retest, fmtDate }
  },
  template: `
    <div>
      <p v-if="error" class="error">{{ error }}</p>
      <template v-if="run">
        <h2>
          {{ run.id }} <span :class="['state', run.state]">{{ run.state }}</span>
          <button class="retest" @click="retest" title="Open a new run with this run's settings, to edit before starting">Re-test</button>
        </h2>
        <table class="key">
          <tr><th>name</th><th>ref</th><th>commit</th><th>date</th><th>subject</th><th v-if="hasNodeModules">node_modules</th></tr>
          <tr v-for="(e, i) in run.key" :key="e.label">
            <td><b>{{ e.name }}</b><small v-if="i === 0"> baseline</small></td>
            <td><code>{{ e.ref }}</code></td>
            <td><code>{{ e.sha.slice(0, 8) }}</code></td>
            <td>{{ e.date }}</td>
            <td class="subject">{{ e.subject }}</td>
            <td v-if="hasNodeModules">{{ e.node_modules }}</td>
          </tr>
        </table>
        <dl class="props">
          <dt>Suites</dt><dd>{{ run.suites.join(', ') }}</dd>
          <template v-if="!run.legacy">
            <dt>Scales</dt><dd>{{ Object.entries(run.scales).map(([s, x]) => s + ': ' + x.join(' ')).join('; ') }}</dd>
            <dt>Settings</dt>
            <dd>{{ run.rounds }} rounds × {{ run.sessions }} sessions<span v-if="run.sessions > 1">, {{ run.delay }} min apart</span>, {{ run.iterations ?? 'default' }} iterations<span v-if="run.only">, only /{{ run.only }}/</span></dd>
          </template>
          <dt>Started</dt><dd>{{ fmtDate(run.started) }}</dd>
          <dt v-if="run.finished">Finished</dt><dd v-if="run.finished">{{ fmtDate(run.finished) }}</dd>
          <dt>Directory</dt><dd><code>{{ run.path }}</code></dd>
        </dl>

        <p v-if="active">
          <progress :max="run.total || 1" :value="run.done"></progress>
          {{ run.done }}/{{ run.total ?? '?' }}<span v-if="run.current"> · {{ run.current }}</span>
          <button class="danger" :disabled="stopping" @click="stop" style="margin-left: 1em">Stop</button>
        </p>
        <p v-if="run.failed" class="error">{{ run.failed }} suite run(s) failed, see the log below.</p>
        <p v-if="run.state === 'died'" class="error">The run's process is no longer running, but it didn't record finishing.</p>
        <div v-if="run.stderr"><h3>Errors</h3><pre class="log">{{ run.stderr }}</pre></div>

        <h3>Report</h3>
        <iframe v-if="run.done" class="report" :src="reportURL"></iframe>
        <p v-else class="muted">No results yet.</p>

        <details v-if="run.summary">
          <summary>Summary (text)</summary>
          <pre>{{ run.summary }}</pre>
        </details>
        <details :open="active">
          <summary>Log (last 200 lines)</summary>
          <pre class="log">{{ run.log || '(empty)' }}</pre>
        </details>
      </template>
      <p v-else-if="!error" class="muted">Loading…</p>
    </div>
  `,
}
