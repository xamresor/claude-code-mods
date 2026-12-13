export type Limit = { percent: number; resetsAt: string | null }

export type Gauge = {
  contextPercent: number | null
  fiveHour: Limit | null
  sevenDay: Limit | null
  lastRequestAt: number | null
  // TTL in minutes the last cached main request asked for.
  lastTtl: number | null
  // The main loop's model at that request, as `$.session.model()` reads it.
  lastModel: string | null
  ttlOverride: number | null
  cachingOff: boolean
  // The next main request writes by design (first request, after a compaction): no miss toast.
  expectWrite: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'session-gauge': { gauge: Gauge; now: number; held: string | null }
  }
}
