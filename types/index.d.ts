/**
 * What Clawd is doing. work/bash have the laptop out; read, web, think, ask
 * and error are without it; rest puts it away then jumps and sleeps, done
 * jumps and sleeps, sleep only sleeps.
 */
export type Phase = 'sleep' | 'work' | 'rest' | 'read' | 'bash' | 'web' | 'think' | 'ask' | 'error' | 'done'

/** The clip on screen: which phase and when it began (its mount key). */
export type Shown = {
  phase: Phase
  since: number
  /** Subagents running: one small Clawd each (three drawn, then "+N"). */
  agents: number
  /** The laptop comes out first: the phase before had none. */
  intro: boolean
}

export type MascotState = Shown & {
  /** The clip just replaced, kept under the new one while that one loads. */
  prev: Shown | null
}

declare module 'claude-code' {
  interface PluginState {
    mascot: { state: Shaped<MascotState> }
  }
}
