import { expect, mock, test } from 'claude-code/testing'

const BAND = {
  hasSurvey: false,
  isWorking: false,
  maxRows: 10,
  bodyColumns: 120,
  scroll: { offset: 0, bodyRows: 9 },
} as never

test('shows context and 5-hour limit from a measurement', async ($, on) => {
  mock.clock(on)
  on('session.model', () => ({ value: 'claude-fable-5-2' }))
  on('session.measure', (_$, e) => ({ changed: e.changed }))

  await $.session.measure({
    context: { tokens: 420_000, window: 1_000_000, percent: 42 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 81.5 },
      { kind: 'seven_day', percentUsed: 37 },
    ],
    changed: ['context', 'rateLimits'],
  })

  const ui = await $.ui.mount({ plugin: 'session-gauge', surface: 'terminal', component: 'AbovePrompt', props: BAND })
  expect(await ui.find({ type: 'Text', text: '42%' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '81.5%' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '37%' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'fable-5-2' })).toBeDefined()
})

test('a limit turns yellow with 10% left and red when it is reached', async ($, on) => {
  mock.clock(on)
  on('session.model', () => ({ value: 'claude-fable-5-2' }))
  on('session.measure', (_$, e) => ({ changed: e.changed }))

  await $.session.measure({
    context: { tokens: 890_000, window: 1_000_000, percent: 89 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 90 },
      { kind: 'seven_day', percentUsed: 100 },
    ],
    changed: ['context', 'rateLimits'],
  })

  const ui = await $.ui.mount({ plugin: 'session-gauge', surface: 'terminal', component: 'AbovePrompt', props: BAND })
  expect((await ui.find({ type: 'Text', text: '89%' }))?.props.color).toBe('success')
  expect((await ui.find({ type: 'Text', text: '90%' }))?.props.color).toBe('warning')
  expect((await ui.find({ type: 'Text', text: '100%' }))?.props.color).toBe('error')
})

test('a limit turns red ahead of the even pace and yellow within 10% of it', async ($, on) => {
  const clock = mock.clock(on)
  on('session.model', () => ({ value: 'claude-fable-5-2' }))
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  const t = Date.parse('2026-11-27T12:00:00Z')
  await clock.set(t)

  await $.session.measure({
    context: { tokens: 100_000, window: 1_000_000, percent: 10 },
    rateLimits: [
      // 10% of the 5-hour window has passed (30 min), 11% is used: ahead of pace.
      { kind: 'five_hour', percentUsed: 11, resetsAt: new Date(t + 270 * 60_000).toISOString() },
      // 50% of the week has passed, 46% is used: within 10% of the pace (above 45%).
      { kind: 'seven_day', percentUsed: 46, resetsAt: new Date(t + 3.5 * 24 * 3_600_000).toISOString() },
    ],
    changed: ['context', 'rateLimits'],
  })

  const ui = await $.ui.mount({ plugin: 'session-gauge', surface: 'terminal', component: 'AbovePrompt', props: BAND })
  expect((await ui.find({ type: 'Text', text: '11%' }))?.props.color).toBe('error')
  expect((await ui.find({ type: 'Text', text: '46%' }))?.props.color).toBe('warning')
})

test('a limit at 90% of the even pace or below stays green', async ($, on) => {
  const clock = mock.clock(on)
  on('session.model', () => ({ value: 'claude-fable-5-2' }))
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  const t = Date.parse('2026-11-27T12:00:00Z')
  await clock.set(t)

  await $.session.measure({
    context: { tokens: 100_000, window: 1_000_000, percent: 10 },
    rateLimits: [{ kind: 'seven_day', percentUsed: 45, resetsAt: new Date(t + 3.5 * 24 * 3_600_000).toISOString() }],
    changed: ['context', 'rateLimits'],
  })

  const ui = await $.ui.mount({ plugin: 'session-gauge', surface: 'terminal', component: 'AbovePrompt', props: BAND })
  expect((await ui.find({ type: 'Text', text: '45%' }))?.props.color).toBe('success')
})

const step = { turnId: 'turn-1', index: 0, model: 'claude-opus-5-5', messageCount: 3 }
const cachedResponse = {
  ...step,
  answer: '',
  toolUses: [],
  stopReason: 'end_turn' as const,
  usage: { model: 'claude-opus-5-5', input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 9000, cache_creation_input_tokens: 200 },
}

const runStep = async ($: Parameters<Parameters<typeof test>[1]>[0], agentId?: string) => {
  const stream = $.turn.step({ ...step, agentId })
  for await (const _ of stream) {
    // drain the stream
  }
}

for (const [label, fiveHour, minutes] of [
  ['within plan limits keeps the 1-hour cache', 40, '50m'],
  ['on usage credits drops to the 5-minute cache', 100, 'cold'],
] as const) {
  test(`cache timer ${label}`, async ($, on) => {
    const clock = mock.clock(on)
    on('turn.step', async function* () {
      return cachedResponse
    })
    on('session.model', () => ({ value: 'claude-opus-5-5' }))
    on('session.measure', (_$, e) => ({ changed: e.changed }))

    await $.session.measure({
      context: { tokens: 1000, window: 1_000_000, percent: 0 },
      rateLimits: [{ kind: 'five_hour', percentUsed: fiveHour }, { kind: 'seven_day', percentUsed: 10 }],
      changed: ['context', 'rateLimits'],
    })
    await runStep($)
    await clock.advance(10 * 60_000)

    const ui = await $.ui.mount({ plugin: 'session-gauge', surface: 'terminal', component: 'AbovePrompt', props: BAND })
    expect(await ui.find({ type: 'Text', text: minutes })).toBeDefined()
  })
}

test('a limit reached after the request keeps the TTL that request asked for', async ($, on) => {
  const clock = mock.clock(on)
  on('turn.step', async function* () {
    return cachedResponse
  })
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  const limits = (fiveHour: number) =>
    $.session.measure({
      context: { tokens: 1000, window: 1_000_000, percent: 0 },
      rateLimits: [{ kind: 'five_hour', percentUsed: fiveHour }, { kind: 'seven_day', percentUsed: 10 }],
      changed: ['context', 'rateLimits'],
    })

  await limits(40)
  await runStep($)
  await limits(100)
  await clock.advance(10 * 60_000)

  const ui = await $.ui.mount({ plugin: 'session-gauge', surface: 'terminal', component: 'AbovePrompt', props: BAND })
  expect(await ui.find({ type: 'Text', text: '50m' })).toBeDefined()
})

test('another model reads none of the cache', async ($, on) => {
  mock.clock(on)
  on('turn.step', async function* () {
    return cachedResponse
  })
  let model = 'claude-opus-5-5'
  on('session.model', () => ({ value: model }))

  await runStep($)
  model = 'claude-sonnet-5-5'

  const ui = await $.ui.mount({ plugin: 'session-gauge', surface: 'terminal', component: 'AbovePrompt', props: BAND })
  expect(await ui.find({ type: 'Text', text: 'cold (model)' })).toBeDefined()
})

test('a subagent request does not start the cache timer', async ($, on) => {
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  mock.clock(on)
  on('turn.step', async function* () {
    return cachedResponse
  })
  await runStep($, 'agent-1')

  const ui = await $.ui.mount({ plugin: 'session-gauge', surface: 'terminal', component: 'AbovePrompt', props: BAND })
  const cache = await ui.find({ type: 'Text', text: ' cache:' })
  expect(cache).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^\d+m$/ })).toBeUndefined()
})

const coldSession = async ($: Parameters<Parameters<typeof test>[1]>[0], on: Parameters<Parameters<typeof test>[1]>[1]) => {
  const clock = mock.clock(on)
  on('turn.step', async function* () {
    return cachedResponse
  })
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  const sent: string[] = []
  on('prompt.submit', (_$, e) => {
    sent.push(e.text)
    return { text: e.text }
  })
  await runStep($)
  await clock.advance(61 * 60_000)
  return sent
}

test('a typed prompt into a cold cache waits for "ok"', async ($, on) => {
  const sent = await coldSession($, on)

  const held = await $.prompt.submit({ text: 'посмотри мод', origin: { kind: 'composer' }, wait: false } as never)
  expect('drop' in held && held.drop !== undefined).toBe(true)
  expect(sent).toEqual([])

  const ui = await $.ui.mount({ plugin: 'session-gauge', surface: 'terminal', component: 'AbovePrompt', props: BAND })
  expect(await ui.find({ type: 'Button', label: 'Отправить' })).toBeDefined()

  await $.prompt.submit({ text: 'ok', origin: { kind: 'composer' }, wait: false } as never)
  expect(sent).toEqual(['посмотри мод'])
})

test('the band button sends the held prompt', async ($, on) => {
  const sent = await coldSession($, on)
  await $.prompt.submit({ text: 'привет', origin: { kind: 'composer' }, wait: false } as never)

  const ui = await $.ui.mount({ plugin: 'session-gauge', surface: 'terminal', component: 'AbovePrompt', props: BAND })
  await ui.press({ key: 'send' })
  expect(sent).toEqual(['привет'])
})
