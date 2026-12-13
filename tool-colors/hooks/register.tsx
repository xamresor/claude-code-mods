import type { Register } from 'claude-code'

type Look = { icon: string; color: string }

const LOOKS: Record<string, Look> = {
  Read: { icon: '»', color: '#5fafff' },
  NotebookRead: { icon: '»', color: '#5fafff' },
  Edit: { icon: '✎', color: '#87d75f' },
  MultiEdit: { icon: '✎', color: '#87d75f' },
  Write: { icon: '✎', color: '#87d75f' },
  NotebookEdit: { icon: '✎', color: '#87d75f' },
  Bash: { icon: '$', color: '#ffaf00' },
  Grep: { icon: '⌕', color: '#d787ff' },
  Glob: { icon: '⌕', color: '#d787ff' },
  WebFetch: { icon: '◎', color: '#00d7d7' },
  WebSearch: { icon: '◎', color: '#00d7d7' },
  Agent: { icon: '◆', color: '#ff87af' },
  Task: { icon: '◆', color: '#ff87af' },
  Skill: { icon: '◇', color: '#ff87af' },
}
const MCP: Look = { icon: '⇄', color: '#afaf87' }
const OTHER: Look = { icon: '•', color: '#a8a8a8' }

const lookOf = (tool: string) => LOOKS[tool] ?? (tool.startsWith('mcp__') ? MCP : OTHER)

const str = (v: unknown) => (typeof v === 'string' ? v : '')

// The one argument that tells calls apart: a path, a command, a pattern, a URL.
const argOf = (tool: string, input: unknown) => {
  const i = (input ?? {}) as Record<string, unknown>
  if (tool === 'Bash') return str(i.description) || str(i.command)
  return (
    str(i.file_path) ||
    str(i.notebook_path) ||
    str(i.pattern) ||
    str(i.url) ||
    str(i.query) ||
    str(i.description) ||
    str(i.skill) ||
    ''
  )
}

const shortTool = (tool: string) => (tool.startsWith('mcp__') ? tool.split('__').slice(1).join(' · ') : tool)

export const register: Register = on => {
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    if (e.surface !== 'terminal') {
      return next(e)
    }

    const { tool, input, isRunning, isErrored, isInterrupted } = e.props
    const look = lookOf(tool)
    const arg = argOf(tool, input)
    const { Box, Text } = $.ui.resolve(e)

    return (
      <Box>
        <Text color={look.color} bold>
          {look.icon} {shortTool(tool)}
        </Text>
        {arg !== '' && (
          <Text color={look.color} wrap="truncate-end">
            {' '}
            {arg}
          </Text>
        )}
        {isRunning && <Text dimColor> …</Text>}
        {isErrored && <Text color="error"> ✗</Text>}
        {isInterrupted && <Text color="warning"> interrupted</Text>}
      </Box>
    )
  }).catch(($, e, next) => next(e))
}
