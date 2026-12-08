import { expect, mock, test } from 'claude-code/testing'

import { AGENTS3_IN, BADGES } from './poses'

const start = { cwd: '/', surface: 'desktop', isInteractive: true } as const
const PANE = {
  plugin: 'mascot',
  component: 'Pane',
  requestId: 'mascot',
  props: {
    title: 'Clawd',
    isFocused: false,
    bodyColumns: 36,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
  surface: 'terminal',
} as const

test('Clawd shows what Claude is doing: thinks, reads, the terminal, an error, done', async ($, on) => {
  const clock = mock.clock(on)
  let failing = false
  mock.store(on, { 'welcomed-4': true })
  mock.session(on)
  on('command.register', () => ({ value: { command: 'mascot' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.messages', () => ({ value: [] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('agent.list', () => ({ value: [] }))
  on('tool.call', () => (failing ? { result: {}, text: 'no', isError: true } : { result: {}, text: 'ok' }) as never)

  const phase = async () => {
    const ui = await $.ui.mount(PANE)
    const text = (await ui.find({ type: 'Text' }))?.text
    await ui.unmount()

    return text
  }

  await $.session.start(start)
  await $.turn.start({ text: 'go', turnId: 't1' })
  expect(await phase()).toBe('thinking…')

  // The task list is bookkeeping: he keeps thinking.
  await $.tool.call({ tool: 'mcp__ccd_turn__update_plan', items: [] } as never)
  expect(await phase()).toBe('thinking…')

  // Straight from thinking: reading shows at once.
  await clock.advance(100)
  await $.tool.call({ tool: 'Read', file_path: '/a' } as never)
  expect(await phase()).toBe('reading…')

  // Too soon after reading: the terminal waits its turn, then shows.
  await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
  expect(await phase()).toBe('reading…')
  await clock.advance(1500)
  await $.turn.start({ text: 'again', turnId: 't2' })
  await clock.advance(1500)
  expect(await phase()).toBe('thinking…')
  // A read and a command that start together: the read still shows first.
  await Promise.all([
    $.tool.call({ tool: 'Read', file_path: '/b' } as never),
    $.tool.call({ tool: 'Bash', command: 'ls' } as never),
  ])
  expect(await phase()).toBe('reading…')
  await clock.advance(1500)
  expect(await phase()).toBe('in the terminal…')

  failing = true
  await $.tool.call({ tool: 'Bash', command: 'false' } as never)
  expect(await phase()).toBe('oops!')
  failing = false
  await clock.advance(2000)
  expect(await phase()).toBe('in the terminal…')

  await $.turn.complete({ turnId: 't1', reason: 'answer' } as never)
  await clock.advance(5000)
  expect(await phase()).toBe('putting the laptop away')
})

test('one small Clawd per running subagent', async ($, on) => {
  const clock = mock.clock(on)
  let running = 0
  mock.store(on, { 'welcomed-4': true })
  mock.session(on)
  on('command.register', () => ({ value: { command: 'mascot' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.messages', () => ({ value: [] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('agent.list', () => ({
    value: Array.from({ length: running }, (_, i) => ({
      id: `a${i}`, description: 'x', type: 'general-purpose', status: 'running', kind: 'local_agent',
    })),
  }) as never)

  const svg = async () => {
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    const source = (await ui.find({ type: 'Svg' }))?.props?.source as string | undefined
    await ui.unmount()

    return source ?? ''
  }

  await $.session.start(start)
  await $.turn.start({ text: 'go', turnId: 't1' })
  running = 5
  for (let i = 0; i < 5; i++) await $.turn.start({ text: 'sub', turnId: `s${i}`, agentId: `a${i}` })
  await clock.advance(100)
  // He takes the laptop out; three small ones drawn, and "+2" for the other two.
  expect(await svg()).toBe(AGENTS3_IN.replace('</svg>', `${BADGES['5']}</svg>`))
})
