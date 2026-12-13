import { expect, test } from 'claude-code/testing'

const row = (tool: string, input: unknown) =>
  ({ tool_use_id: 't1', tool, input, isRunning: false, isErrored: false, isInterrupted: false }) as never

test('a Bash row shows its description in the Bash color', async $ => {
  const ui = await $.ui.mount({
    plugin: 'tool-colors',
    surface: 'terminal',
    component: 'ToolUse',
    props: row('Bash', { command: 'ls -la', description: 'List files' }),
  })
  const arg = await ui.find({ type: 'Text', text: / List files/ })
  expect(arg?.props.color).toBe('#ffaf00')
})

test('an MCP tool gets the mcp icon and a short name', async $ => {
  const ui = await $.ui.mount({
    plugin: 'tool-colors',
    surface: 'terminal',
    component: 'ToolUse',
    props: row('mcp__qmd__query', { query: 'storage' }),
  })
  expect(await ui.find({ type: 'Text', text: /⇄ qmd · query/ })).toBeDefined()
})
