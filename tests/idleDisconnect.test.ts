import assert from "node:assert/strict";
import test from "node:test";
import { PlayerState, type KazagumoPlayer } from "kazagumo";
import type { AppConfig } from "../src/config.js";
import { GuildAudioSession } from "../src/player/GuildAudioSession.js";

function sessionFor(player: KazagumoPlayer) {
  const config = { playback: { defaultVolume: 0.75 } } as AppConfig;
  const session = new GuildAudioSession("guild", "bot", config, {} as never);
  (session as unknown as { player: KazagumoPlayer }).player = player;
  return session;
}

function playerFixture(overrides: Partial<{ playing: boolean; current: unknown; size: number }> = {}) {
  return {
    state: PlayerState.CONNECTED,
    playing: overrides.playing ?? false,
    queue: { current: overrides.current, size: overrides.size ?? 0 }
  } as unknown as KazagumoPlayer;
}

test("schedules idle disconnect after a failed first play", () => {
  const session = sessionFor(playerFixture());

  session.scheduleIdleDisconnectIfIdle();

  assert.ok((session as unknown as { idleTimer?: NodeJS.Timeout }).idleTimer);
});

test("does not schedule idle disconnect while playback or a queue exists", () => {
  for (const player of [playerFixture({ playing: true }), playerFixture({ current: {} }), playerFixture({ size: 1 })]) {
    const session = sessionFor(player);
    session.scheduleIdleDisconnectIfIdle();
    assert.equal((session as unknown as { idleTimer?: NodeJS.Timeout }).idleTimer, undefined);
  }
});
