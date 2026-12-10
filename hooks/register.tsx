import { atom, read, update } from 'claude-code'
import type { CoreEngineInterface, Register, Timer } from 'claude-code'

import type { MascotState, Mini, MiniPose, Phase, Shown } from '../types'
import { H, SLEEP, W, WORK } from './art'
import * as P from './poses'

const PANE = 'mascot'
const TITLE = 'Clawd'
// Pixel art at the narrowest pane: 2x, a 270 px drawing in COLUMNS cells.
const SCALE = 2
// One art pixel is W/54 = 2.5 drawing units, so a scale in steps of 0.4 keeps
// every pixel a whole number of screen pixels: sharp at any size.
const STEP = 0.4
// About how tall a row of the desktop pane is, in px: caps the size so a
// wide but short pane never makes him taller than the room he stands in.
const ROW_PX = 17
// A turn that ends and another that starts this soon after (a queued
// message) keeps him typing instead of putting the laptop away and back.
const SETTLE_MS = 2500
// Rows the pane's header takes.
const CHROME_ROWS = 6

const state = atom(
  { plugin: 'mascot', key: 'state' } as const,
  { phase: 'sleep', since: 0, agents: 0, minis: [], intro: false, prev: null } as MascotState,
  { shape: 'mascot-7' },
)

// Pending "put the laptop away"; a new turn cancels it.
let settle: Timer | undefined

const LAPTOP: ReadonlySet<Phase> = new Set<Phase>(['work', 'bash'])

// Laid over whatever Clawd does: a small Clawd per subagent at the right,
// each standing on the head of the one below (it moves with that one's
// head, frame by frame), each in its own subagent's pose; past three, "+N".
const SHOWN_MINIS = 3
const tower = (poses: MiniPose[]): string => {
  const [pose, ...rest] = poses
  if (pose === undefined) return ''
  const head = P.HEADS[pose]
  const up = rest.length > 0 && head !== undefined ? `<g transform="translate(0 ${head[0]})">${head[1]}${tower(rest)}</g>` : ''

  return (P.MINIS[pose] ?? '') + up
}
const overlay = (shown: Shown): string => {
  const minis: MiniPose[] = shown.minis.slice(0, SHOWN_MINIS).map(m => m.pose)
  while (minis.length < Math.min(shown.agents, SHOWN_MINIS)) minis.push('work')

  return tower(minis) + (P.BADGES[String(Math.min(shown.agents, 12))] ?? '')
}

const own = (shown: Shown): string => {
  const crowded = shown.agents > 0
  switch (shown.phase) {
    case 'work':
      return shown.intro ? WORK : P.TYPING
    case 'bash':
      return shown.intro ? P.BASH_IN : P.BASH
    case 'read':
      return P.READ
    case 'web':
      // Held out to the side, the lens would sweep through the small ones.
      return crowded ? P.WEB_NEAR : P.WEB
    case 'think':
      return P.THINK
    case 'ask':
      return P.ASK
    case 'error':
      return P.ERROR
    // At session start there is nothing to celebrate: he just sleeps.
    case 'rest':
      return shown.since > 0 ? P.DONE_LAPTOP : SLEEP
    case 'done':
      return shown.since > 0 ? P.DONE : SLEEP
    default:
      return SLEEP
  }
}

// Facing us, his arm reaches where a small one's laptop is: with small ones
// beside him he steps this many cells to the left. Side-on he already fits.
const MAKE_ROOM = 3

const clip = (shown: Shown): string => {
  const base = own(shown)
  if (shown.agents <= 0 || shown.phase === 'sleep' || shown.phase === 'rest' || shown.phase === 'done') return base
  const open = base.indexOf('>') + 1
  const body = base.slice(open, -'</svg>'.length)
  const moved = LAPTOP.has(shown.phase) ? body : `<g transform="translate(${-MAKE_ROOM} 0)">${body}</g>`

  return `${base.slice(0, open)}${moved}${overlay(shown)}</svg>`
}

const label: Record<Phase, string> = {
  sleep: 'sleeping',
  work: 'coding…',
  rest: 'putting the laptop away',
  read: 'reading…',
  bash: 'in the terminal…',
  web: 'searching the web…',
  think: 'thinking…',
  ask: 'waiting for you',
  error: 'oops!',
  done: 'done!',
}

// What Claude's own tool call shows. Subagents' calls do not move him: they
// are the small ones.
const poseFor = (tool: string): Phase | undefined => {
  // Bookkeeping (the task list, the turn's wrap-up, the app's own panes) is
  // not work he should show: it would cut in on the real pose.
  if (/^(TodoWrite|TaskCreate|TaskUpdate|TaskList|TaskGet)$/.test(tool) || tool.startsWith('mcp__ccd_')) return undefined
  if (/^(Read|Grep|Glob|LS|NotebookRead|ToolSearch|Skill|ListMcpResourcesTool|ReadMcpResourceTool)$/.test(tool)) return 'read'
  if (/^(Bash|BashOutput|KillShell|Monitor|TaskStop)$/.test(tool) || tool.startsWith('mcp__terminal__')) return 'bash'
  if (/^(WebSearch|WebFetch)$/.test(tool) || /^mcp__(Claude_Browser|claude-in-chrome|chrome-devtools)__/.test(tool)) return 'web'
  if (/^(AskUserQuestion|ExitPlanMode)$/.test(tool)) return 'ask'

  return 'work'
}

// Switch phase. One clip at a time: both are transparent, so keeping the
// old one under the new one showed two of him at once. The laptop comes out
// only when the phase before had none.
const go = async ($: Pick<CoreEngineInterface, 'state'>, phase: Phase, at: number) => {
  await update($, state, now => {
    if (now.phase === phase) return now
    const intro = LAPTOP.has(phase) && !LAPTOP.has(now.phase)

    return { ...now, phase, since: at, intro, prev: null }
  })
}

// The laptop comes out once: a redraw for the small ones after that must not
// take it out again (WORK's own intro is 1270 ms).
const INTRO_MS = 1300

const setMinis = async ($: Pick<CoreEngineInterface, 'state' | 'clock'>, fn: (minis: Mini[], agents: number) => [Mini[], number]) => {
  const at = await $.clock.now()
  await update($, state, now => {
    const [minis, agents] = fn(now.minis, now.agents)
    const same =
      agents === now.agents && minis.length === now.minis.length && minis.every((m, i) => m.id === now.minis[i]?.id && m.pose === now.minis[i]?.pose)
    if (same) return now

    return { ...now, minis, agents, intro: now.intro && at - now.since < INTRO_MS }
  })
}

const OFF_KEY = 'off'
const isOff = async ($: Pick<CoreEngineInterface, 'store'>) => (await $.store.get(OFF_KEY)) === true

// Shown in the chat once, the first session after install, and again on
// `/mascot help`: everything a new user needs, with nothing to look up.
// (1.1.0 to 1.2.1 marked it shown without it reaching a seen chat: a new key
// shows it once more to those who installed them.)
const WELCOMED_KEY = 'welcomed-4'
const HELP = [
  'Clawd mascot is installed.',
  '',
  'What it is: Clawd is a little pixel mascot in a narrow panel on the right of the chat. While Claude works on your request, he shows what Claude is doing: reading, typing on a laptop, the terminal, a magnifying glass for the web, a small Clawd for each helper agent. When Claude is done, he jumps for joy and falls asleep. He is just for fun: he changes nothing about how Claude works.',
  '',
  'Commands (type them in the message box, like a normal message, and press Enter):',
  '• /mascot off: hides Clawd everywhere, in this chat and in new ones, until you type /mascot on. Nothing is deleted; he just waits until you call him back.',
  '• /mascot on: shows the panel with Clawd again.',
  '• /mascot: switches. If Clawd is showing, it hides him; if he is hidden, it shows him.',
  '• /mascot help: shows these instructions again.',
  '',
  'The × on the panel hides Clawd only in this chat. In your next chat he is back.',
  '',
  'To remove the mod completely: ask Claude "remove the Clawd mascot mod", or run in Terminal: claude plugin uninstall mascot@clawd-mascot',
].join('\n')

// A notice row in the conversation itself: stored at once, so it is there
// whenever the chat is drawn, and never read by the model.
const welcome = async ($: Pick<CoreEngineInterface, 'session' | 'store'>) => {
  if ((await $.store.get(WELCOMED_KEY)) === true) return
  const res = await $.session
    .append({ message: { type: 'system', content: [{ type: 'text', text: HELP }] } })
    .catch(() => undefined)
  if (res === undefined || (typeof res === 'object' && res !== null && 'deny' in res)) return
  await $.store.set(WELCOMED_KEY, true).catch(() => undefined)
}

// As narrow as the pane gets while Clawd still fits: the drawing is 270 px.
const COLUMNS = 36
// Body cells at that width (less the frame): the width he is drawn 2x at.
const BASE_BODY = COLUMNS - 2

// Rows from the pane's top to its bottom edge, short enough never to scroll.
const stageRows = (windowRows: number | undefined, bodyRows: number | undefined): number => {
  const byWindow = (windowRows ?? 24) - CHROME_ROWS

  return Math.max(4, bodyRows === undefined ? byWindow : Math.min(byWindow, bodyRows))
}

// Grows with the pane: as wide a share of it as at its narrowest, and never
// taller than the pane's own room.
const scaleFor = (bodyColumns: number | undefined, bodyRows: number | undefined): number => {
  const byWidth = SCALE * Math.max(1, (bodyColumns ?? BASE_BODY) / BASE_BODY)
  const byHeight = bodyRows === undefined ? byWidth : ((bodyRows - 1) * ROW_PX) / H
  const s = Math.floor(Math.min(byWidth, byHeight) / STEP + 1e-6) * STEP

  return Math.max(SCALE, s)
}
const open = ($: Pick<CoreEngineInterface, 'ui'>) => $.ui.open({ id: PANE, title: TITLE, columns: COLUMNS })

// Only in a session a person is looking at (the pane was placed on a screen)
// and only once its conversation has begun: the desktop app starts a session
// before its first message, and a row added then is never saved. Installed
// from a chat, the mod loads into that chat, which has begun: the note comes
// at once. In a fresh session it waits for the first message.
let pending = false
const hasBegun = async ($: Pick<CoreEngineInterface, 'session'>) => {
  const rows = await $.session.messages().catch(() => undefined)

  return Array.isArray(rows) && rows.length > 0
}
const welcomeWhereSeen = async (
  $: Pick<CoreEngineInterface, 'session' | 'store'>,
  opened: { isPlaced: boolean } | undefined,
) => {
  if (opened?.isPlaced !== true) return
  if (await hasBegun($)) await welcome($)
  else pending = true
}

// Clawd keeps working while Claude or any subagent of this session is still
// at work; background shell commands do not count. Each running subagent is
// a small Clawd typing beside him. He puts the laptop away only once all of
// them are done, checking again while agents still run.
let mainBusy = false
const agentsRunning = async ($: Pick<CoreEngineInterface, 'agent'>) => {
  const agents = await $.agent.list().catch(() => [])

  return agents.filter(a => a.status === 'running').length
}

// A pose stays up at least this long, so quick calls one after another do
// not make him flicker; the latest one asked for wins.
const HOLD_MS = 1200
// The "!" after a failed call, then back to what he was doing.
const ERROR_MS = 1400
let wanted: Phase | undefined
// Poses asked for while one is held: each still gets its turn, in order.
// Only the first and the newest wait, so he never falls far behind.
let queue: Phase[] = []
let hold: Timer | undefined
let oops: Timer | undefined

type Engine = Pick<CoreEngineInterface, 'clock' | 'state' | 'agent'>

// Thinking, sleeping and the jump at the end give way at once.
const YIELDS: ReadonlySet<Phase> = new Set<Phase>(['think', 'sleep', 'rest', 'done'])

const drain = ($: Engine, after: number) => {
  hold = $.clock.after(after, () => {
    hold = undefined
    void (async () => {
      const next = queue.shift()
      if (next === undefined || oops !== undefined) return
      await go($, next, await $.clock.now())
      if (queue.length > 0) drain($, HOLD_MS)
    })()
  })
}

const showNow = async ($: Engine, phase: Phase) => {
  wanted = phase
  if (oops !== undefined) return
  const now = await read($, state)
  const at = await $.clock.now()
  const left = now.since + HOLD_MS - at
  if (hold === undefined && (left <= 0 || now.phase === phase || YIELDS.has(now.phase))) {
    await go($, phase, at)

    return
  }
  if (queue[queue.length - 1] === phase || (queue.length === 0 && now.phase === phase)) return
  queue = queue.length >= 2 ? [queue[0]!, phase] : [...queue, phase]
  if (hold === undefined) drain($, Math.max(0, left))
}

// Calls that start together (a read and a command side by side) ask one
// after another, each seeing where the last left him.
let lock: Promise<void> = Promise.resolve()
const show = ($: Engine, phase: Phase): Promise<void> => {
  lock = lock.then(() => showNow($, phase)).catch(() => undefined)

  return lock
}

const failed = async ($: Engine) => {
  const now = await read($, state)
  const back = wanted ?? now.phase
  hold?.cancel()
  hold = undefined
  queue = []
  oops?.cancel()
  await go($, 'error', await $.clock.now())
  oops = $.clock.after(ERROR_MS, () => {
    oops = undefined
    void (async () => {
      if (mainBusy) await go($, wanted ?? back, await $.clock.now())
    })()
  })
}

// The small ones: one per running subagent, in the order they started; a
// new one starts out thinking.
const runningIds = async ($: Pick<CoreEngineInterface, 'agent'>) => {
  const agents = await $.agent.list().catch(() => [])

  return agents.filter(a => a.status === 'running').map(a => a.id)
}
const countAgents = async ($: Engine) => {
  const ids = await runningIds($)
  await setMinis($, minis => {
    const kept = minis.filter(m => ids.includes(m.id))
    const added = ids.filter(id => !kept.some(m => m.id === id)).map(id => ({ id, pose: 'think' as MiniPose }))

    return [[...kept, ...added], ids.length]
  })
}
const miniPose = async ($: Engine, id: string, pose: MiniPose) => {
  await setMinis($, (minis, agents) => {
    const has = minis.some(m => m.id === id)
    const next = has ? minis.map(m => (m.id === id ? { ...m, pose } : m)) : [...minis, { id, pose }]

    return [next, Math.max(agents, next.length)]
  })
}
// A subagent's failed call: its small one shows "!", then goes back.
const miniOops = new Map<string, Timer>()
const miniFailed = async ($: Engine, id: string, back: MiniPose) => {
  miniOops.get(id)?.cancel()
  await miniPose($, id, 'error')
  miniOops.set(
    id,
    $.clock.after(ERROR_MS, () => {
      miniOops.delete(id)
      void miniPose($, id, back)
    }),
  )
}

const settleSoon = ($: Engine) => {
  settle?.cancel()
  settle = $.clock.after(SETTLE_MS, () => {
    settle = undefined
    void (async () => {
      if (mainBusy) return
      if ((await agentsRunning($)) > 0) {
        // Claude waits on its subagents: he keeps typing with them.
        await countAgents($)
        await show($, 'work')
        settleSoon($)

        return
      }
      hold?.cancel()
      hold = undefined
      oops?.cancel()
      oops = undefined
      wanted = undefined
      queue = []
      const now = await read($, state)
      if (now.phase === 'sleep' || now.phase === 'rest' || now.phase === 'done') return
      await update($, state, s => ({ ...s, agents: 0, minis: [] }))
      await go($, LAPTOP.has(now.phase) ? 'rest' : 'done', await $.clock.now())
    })()
  })
}

// Closed with the pane's × in this session: he stays away for the rest of it
// and comes back in the next one. Each session runs its own copy of the mod.
let closedHere = false
const shouldShow = async ($: Pick<CoreEngineInterface, 'store'>) => !closedHere && !(await isOff($))

export const register: Register = on => {
  // `/mascot off` hides him everywhere until `/mascot on` (remembered across
  // sessions); the pane's × hides him only in this session.
  on('session.start', async ($, e, next) => {
    await update($, state, now => ({ ...now, phase: 'sleep' as Phase, since: 0, agents: 0, minis: [], intro: false, prev: null }))
    await $.command.register({
      name: 'mascot',
      description: 'Show or hide the Clawd pane (/mascot on, /mascot off, /mascot help)',
    })
    const opening = (await shouldShow($)) ? open($).catch(() => undefined) : undefined
    const ran = await next(e)
    await welcomeWhereSeen($, await opening)

    return ran
  })

  on('session.attach', async ($, e, next) => {
    const ran = await next(e)
    if (await shouldShow($)) await welcomeWhereSeen($, await open($).catch(() => undefined))

    return ran
  })

  on('command.run', { command: 'mascot' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg === 'help') {
      return { text: HELP }
    }
    const turnOn = arg === 'on' ? true : arg === 'off' ? false : !(await shouldShow($))
    await $.store.set(OFF_KEY, !turnOn)
    if (turnOn) {
      closedHere = false
      await open($)

      return { text: 'Clawd is on. /mascot off hides him.' }
    }
    await $.ui.close({ id: PANE })

    return { text: 'Clawd is off, in new chats too. /mascot on brings him back.' }
  })

  on('ui.close', async ($, e, next) => {
    if (e.id === PANE && e.origin.kind === 'person') closedHere = true
    // What the last close was, kept so a close that never arrives shows up.
    void $.store.set('last-close', `${e.id}:${e.origin.kind}`).catch(() => undefined)

    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined && pending) {
      pending = false
      await welcome($)
    }
    settle?.cancel()
    settle = undefined
    if (e.agentId === undefined) {
      // Claude's own turn: he thinks until the first tool call.
      mainBusy = true
      await show($, 'think')
    } else {
      // A subagent's: one more small Clawd, thinking first.
      await countAgents($)
      await miniPose($, e.agentId, 'think')
    }

    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const pose = poseFor(e.tool)
    const agent = e.agentId
    if (agent === undefined) {
      // Spawning or waiting on subagents: the small ones appear as they start.
      if (/^(Agent|Task|Workflow)$/.test(e.tool)) await countAgents($)
      if (pose !== undefined) await show($, pose)
    } else if (pose !== undefined && pose !== 'ask') {
      // A subagent's call: its own small Clawd shows it.
      await miniPose($, agent, pose as MiniPose)
    }
    const ran = await next(e)
    if (pose !== undefined && ran.isError === true) {
      if (agent === undefined) await failed($)
      else await miniFailed($, agent, pose as MiniPose)
    } else if (agent === undefined && /^(Agent|Task|Workflow)$/.test(e.tool)) await countAgents($)

    return ran
  })

  // A call that waits for a person's yes: he waves.
  on('tool.check', async ($, e, next) => {
    const verdict = await next(e)
    if (e.agentId === undefined && verdict.decision === 'ask' && e.tool_use_id !== undefined) await show($, 'ask')

    return verdict
  })

  on('turn.complete', async ($, e, next) => {
    const agent = e.agentId
    if (agent === undefined) mainBusy = false
    else {
      // That subagent is done: its small Clawd goes.
      miniOops.get(agent)?.cancel()
      miniOops.delete(agent)
      await setMinis($, (minis, agents) => [minis.filter(m => m.id !== agent), Math.max(0, agents - 1)])
    }
    settleSoon($)

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const now = await read($, state)

    if (e.surface === 'terminal') {
      return (
        <Box flexDirection="column">
          <Text dimColor={!LAPTOP.has(now.phase)}>{label[now.phase]}</Text>
        </Box>
      )
    }
    const { Svg } = $.ui.resolve(e)
    const scale = scaleFor(e.props.bodyColumns, e.props.scroll?.bodyRows)
    const width = Math.round(W * scale)
    const height = Math.round(H * scale)
    // One element for all phases: a new phase swaps its source in place, so
    // the old picture stays until the new one is ready. A redraw within a
    // phase keeps the same source and never restarts it.
    const layer = (shown: Shown) => (
      <Box key="clip">
        <Svg
          source={clip(shown)}
          alt={`Clawd ${label[shown.phase]}`}
          width={width}
          height={height}
          // Drawn as an image, not a sandboxed frame: a frame reloads blank
          // on every swap (he blinked out), an image swaps in place.
        />
      </Box>
    )

    // The whole pane less its header, with him standing on its bottom edge,
    // short enough that the pane never scrolls.
    return (
      <Box
        flexDirection="column"
        justifyContent="flex-end"
        // The canvas is centred on his body, so centring it centres him.
        alignItems="center"
        // The pane's own rows: in a split pane (another tab under it) the
        // window's rows put his feet below the pane's bottom edge, out of sight.
        height={stageRows(e.viewport?.rows, e.props.scroll?.bodyRows)}
        gap={0}
      >
        {/* Box sizes count text cells, not pixels: leave them off and let
            the drawing's own pixel size set the stage. */}
        <Box key="stage">{layer(now)}</Box>
      </Box>
    )
  })
}
