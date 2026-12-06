import assert from "node:assert/strict";
import test from "node:test";
import { PlayerManager } from "../src/player/PlayerManager.js";

test("does not block a media request behind a global playback restore", async () => {
  const manager = Object.create(PlayerManager.prototype) as PlayerManager;
  Object.assign(manager, {
    restoreTask: new Promise<void>(() => undefined),
    restoringPlaybackState: true,
    shuttingDown: false,
    mediaRequestQueues: new Map()
  });

  assert.equal(await manager.runMediaRequest("guild", async () => "played"), "played");
});
