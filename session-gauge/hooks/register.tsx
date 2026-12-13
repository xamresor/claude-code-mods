import { atom, read, update } from 'claude-code'
import type { Register, SessionRateLimit } from 'claude-code'

import type { Gauge, Limit } from '../types'

const gauge = atom({ plugin: 'session-gauge', key: 'gauge' } as const, {
  contextPercent: null,
  fiveHour: null,
  sevenDay: null,
  lastRequestAt: null,
  lastTtl: null,
  lastModel: null,
  ttlOverride: null,
  cachingOff: false,
  expectWrite: true,
} as Gauge)
const now = atom({ plugin: 'session-gauge', key: 'now' } as const, 0)
// A prompt held back while the cache is cold, until the person confirms it.
const held = atom({ plugin: 'session-gauge', key: 'held' } as const, null as string | null)

const FIVE_HOURS_MS = 5 * 3_600_000
const WEEK_MS = 7 * 24 * 3_600_000

const limitOf = (limits: SessionRateLimit[], kind: string, was: Limit | null): Limit | null => {
  const l = limits.find(x => x.kind === kind)
  return l ? { percent: l.percentUsed, resetsAt: l.resetsAt ?? null } : was
}

// How much of a limit window has passed, 0..100: the even pace to compare usage with.
const elapsed = (resetsAt: string, windowMs: number, t: number) =>
  Math.min(100, Math.max(0, Math.round(100 - ((Date.parse(resetsAt) - t) / windowMs) * 100)))

// Yellow when 10% or less is left, red when the limit is reached or passed.
const usedColor = (percent: number) => (percent >= 100 ? 'error' : percent >= 90 ? 'warning' : 'success')

// Against the even pace: red when the use runs ahead of it, yellow when it is
// within 10% of it. The absolute colour wins when it is stronger.
const RANK = { success: 0, warning: 1, error: 2 } as const
const limitColor = (l: Limit, windowMs: number, t: number) => {
  const absolute = usedColor(l.percent)
  if (l.resetsAt === null) return absolute
  const pace = elapsed(l.resetsAt, windowMs, t)
  const byPace = l.percent > pace ? 'error' : l.percent > pace * 0.9 ? 'warning' : 'success'
  return RANK[byPace] > RANK[absolute] ? byPace : absolute
}

const ttlMinutes = (value: string | undefined): number | null =>
  value === '1h' ? 60 : value === '5m' ? 5 : null

// The main conversation's cache lifetime, in the order of
// https://code.claude.com/docs/en/prompt-caching#choose-the-ttl-yourself.
// Without an override: 1h on a subscription within its limits, 5m on usage
// credits (a window at 100%) and off a subscription (no limit windows).
const cacheTtl = (g: Gauge): number => {
  if (g.ttlOverride !== null) return g.ttlOverride
  if (g.fiveHour === null && g.sevenDay === null) return 5
  return (g.fiveHour?.percent ?? 0) >= 100 || (g.sevenDay?.percent ?? 0) >= 100 ? 5 : 60
}

// The lifetime counts from the start of the request that read or wrote the cache,
// with the TTL that request asked for: hitting a limit later does not shorten it.
const minutesLeft = (g: Gauge, t: number) =>
  g.lastRequestAt === null || g.lastTtl === null
    ? null
    : Math.ceil((g.lastRequestAt + g.lastTtl * 60_000 - t) / 60_000)

// Each model has its own cache: after /model the new one starts cold.
const isCold = (g: Gauge, model: string, t: number) => {
  const left = minutesLeft(g, t)
  return left !== null && (left <= 0 || (g.lastModel !== null && g.lastModel !== model))
}

// A request that wrote more than it read rebuilt the prefix instead of reusing it.
const MISS_MIN_TOKENS = 20_000
const isMiss = (u: { cache_read_input_tokens: number; cache_creation_input_tokens: number }) =>
  u.cache_creation_input_tokens >= MISS_MIN_TOKENS && u.cache_read_input_tokens < u.cache_creation_input_tokens

// Only what the person typed is held: notifications, peers and schedules pass.
const isTyped = (kind: string) => kind === 'composer' || kind === 'bridge'
const isOk = (text: string) => /^(ok|ок|okay|да|go)$/i.test(text.trim())

const kTokens = (n: number) => `${Math.round(n / 1000)}k`

// The band shows the model without the vendor prefix and the date suffix: "fable-5-2".
const modelLabel = (model: string) => model.replace(/^claude-/, '').replace(/-\d{8}$/, '').replace(/\[.*\]$/, '')

const resetIn = (iso: string, t: number) => {
  const min = Math.max(0, Math.round((Date.parse(iso) - t) / 60_000))
  if (min >= 1440) return `${Math.floor(min / 1440)}d${Math.floor((min % 1440) / 60)}h`
  return min >= 60 ? `${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}m` : `${min}m`
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const t0 = await $.clock.now()
    await update($, now, () => t0)
    $.clock.every(30_000, async () => {
      const t = await $.clock.now()
      await update($, now, () => t)
    })

    const usage = await $.session.usage()
    const settings = (await $.settings.read()) as { promptCacheTtl?: string }
    const ttlOverride =
      (await $.env.get('FORCE_PROMPT_CACHING_5M')) === '1'
        ? 5
        : (ttlMinutes(await $.env.get('CLAUDE_CODE_PROMPT_CACHE_TTL')) ??
          ttlMinutes(settings.promptCacheTtl) ??
          ((await $.env.get('ENABLE_PROMPT_CACHING_1H')) === '1' ? 60 : null))
    const cachingOff = (await $.env.get('DISABLE_PROMPT_CACHING')) === '1'
    await update($, gauge, g => ({
      ...g,
      ttlOverride,
      cachingOff,
      contextPercent: usage.context.percent ?? g.contextPercent,
      fiveHour: limitOf(usage.rateLimits, 'five_hour', g.fiveHour),
      sevenDay: limitOf(usage.rateLimits, 'seven_day', g.sevenDay),
    }))

    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    await update($, gauge, g => ({
      ...g,
      contextPercent: e.context.percent ?? g.contextPercent,
      fiveHour: limitOf(e.rateLimits, 'five_hour', g.fiveHour),
      sevenDay: limitOf(e.rateLimits, 'seven_day', g.sevenDay),
    }))

    return next(e)
  })

  // Main conversation only: a subagent's requests use a cache of their own.
  on('turn.step', async function* ($, e, next) {
    const startedAt = await $.clock.now()
    const result = yield* next(e)
    const usage = result.usage
    const cached = (usage?.cache_read_input_tokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0)
    if (e.agentId === undefined && usage !== undefined && cached > 0) {
      const model = await $.session.model()
      const was = await read($, gauge)
      // The first request of a conversation and the one after a compaction write by design.
      if (!was.expectWrite && isMiss(usage)) {
        $.ui.toast(`Cache miss: ${kTokens(usage.cache_creation_input_tokens)} tokens written again`)
      }
      await update($, gauge, g => ({
        ...g,
        lastRequestAt: startedAt,
        lastTtl: cacheTtl(g),
        lastModel: model,
        expectWrite: false,
      }))
    }

    return result
  })

  // Compaction replaces the history: the next request writes the summary anew.
  on('session.compact', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined && e.trigger !== 'precompute' && !('skip' in result)) {
      await update($, gauge, g => ({ ...g, expectWrite: true }))
    }

    return result
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const t = await $.clock.now()
    await update($, now, () => t)

    return next(e)
  })

  // A /clear starts a new conversation: the old prefix is not reused.
  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      await update($, gauge, g => ({ ...g, lastRequestAt: null, lastTtl: null, lastModel: null, expectWrite: true }))
    }

    return next(e)
  })

  // A cold cache makes the next request pay for the whole context again:
  // hold the prompt until the person types "ok" or presses the band's button.
  on('prompt.submit', async ($, e, next) => {
    const pending = await read($, held)
    if (pending !== null && isTyped(e.origin.kind) && !e.command && isOk(e.text)) {
      await update($, held, () => null)
      return next({ ...e, text: pending })
    }

    const g = await read($, gauge)
    const cold = !g.cachingOff && isCold(g, await $.session.model(), await $.clock.now())
    if (!cold) {
      return next(e)
    }

    // Images cannot be held and sent again: let them through with a warning.
    if (!isTyped(e.origin.kind) || e.command || e.isMeta || e.turnId !== undefined || e.attachments?.length) {
      $.ui.toast('Cache is cold: this request pays for the whole context again')
      return next(e)
    }

    await update($, held, () => e.text)
    return { drop: 'Кэш холодный: запрос заново оплатит весь контекст. Напиши ok или нажми «Отправить» над полем ввода.' }
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) {
      return next(e)
    }

    const pending = await read($, held)
    const g = await read($, gauge)
    // Reading `now` re-renders the band on each clock tick.
    await read($, now)
    const t = await $.clock.now()
    const { Box, Button, Text } = $.ui.resolve(e)

    if (pending !== null) {
      const preview = pending.length > 40 ? `${pending.slice(0, 40)}…` : pending
      return (
        <Box>
          <Text color="error">Кэш холодный, сообщение ждёт: </Text>
          <Text dimColor>«{preview}» </Text>
          <Button
            key="send"
            label="Отправить"
            hotkey="s"
            variant="primary"
            onPress={async () => {
              await update($, held, () => null)
              await $.prompt.submit({ text: pending, asUser: true })
            }}
          />
          <Text> </Text>
          <Button key="cancel" label="Отмена" hotkey="c" onPress={() => update($, held, () => null)} />
        </Box>
      )
    }

    const cacheLeft = minutesLeft(g, t)
    const model = await $.session.model()
    const modelChanged = g.lastModel !== null && g.lastModel !== model

    return (
      <Box>
        <Text color="claude">{modelLabel(model)}</Text>
        <Text dimColor> ctx:</Text>
        {g.contextPercent === null ? (
          <Text dimColor>—</Text>
        ) : (
          <Text color={usedColor(g.contextPercent)}>{g.contextPercent}%</Text>
        )}
        <Text dimColor> 5h:</Text>
        {g.fiveHour == null ? (
          <Text dimColor>—</Text>
        ) : (
          <Text color={limitColor(g.fiveHour, FIVE_HOURS_MS, t)}>{g.fiveHour.percent}%</Text>
        )}
        {g.fiveHour?.resetsAt != null && (
          <Text dimColor>
            /{elapsed(g.fiveHour.resetsAt, FIVE_HOURS_MS, t)}% (⏱ {resetIn(g.fiveHour.resetsAt, t)})
          </Text>
        )}
        <Text dimColor> w:</Text>
        {g.sevenDay == null ? (
          <Text dimColor>—</Text>
        ) : (
          <Text color={limitColor(g.sevenDay, WEEK_MS, t)}>{g.sevenDay.percent}%</Text>
        )}
        {g.sevenDay?.resetsAt != null && (
          <Text dimColor>
            /{elapsed(g.sevenDay.resetsAt, WEEK_MS, t)}% (⏱ {resetIn(g.sevenDay.resetsAt, t)})
          </Text>
        )}
        <Text dimColor> cache:</Text>
        {g.cachingOff ? (
          <Text dimColor>off</Text>
        ) : cacheLeft === null ? (
          <Text dimColor>—</Text>
        ) : e.props.isWorking ? (
          <Text color="success">warm</Text>
        ) : modelChanged ? (
          <Text color="error">cold (model)</Text>
        ) : cacheLeft > 0 ? (
          <Text color={cacheLeft <= Math.min(5, (g.lastTtl ?? 60) / 2) ? 'warning' : 'success'}>{cacheLeft}m</Text>
        ) : (
          <Text color="error">cold</Text>
        )}
      </Box>
    )
  })
}
