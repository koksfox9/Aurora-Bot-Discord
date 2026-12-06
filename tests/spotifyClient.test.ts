import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { AppConfig } from "../src/config.js";
import { SpotifyClient } from "../src/sources/SpotifyClient.js";

test("shares one expired user-token refresh across concurrent Spotify requests", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "aurora-spotify-test-"));
  const tokenFile = path.join(dataDir, "spotify-tokens.json");
  await writeFile(
    tokenFile,
    JSON.stringify({ users: { user: { accessToken: "expired", refreshToken: "refresh", expiresAt: 0 } } }),
    "utf8"
  );

  const spotifyConfig = {
    spotify: { clientId: "client", clientSecret: "secret", redirectUri: "https://example.com/callback" },
    data: { tokenFile }
  } as AppConfig;
  const client = new SpotifyClient(spotifyConfig);
  const originalFetch = globalThis.fetch;
  let refreshRequests = 0;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url === "https://accounts.spotify.com/api/token") {
      refreshRequests += 1;
      return Response.json({ access_token: "fresh", expires_in: 3600 });
    }
    assert.match(url, /\/v1\/me\/playlists/);
    return Response.json({ items: [], next: null });
  };

  try {
    await client.init();
    await Promise.all([client.listUserPlaylists("user"), client.listUserPlaylists("user")]);
    assert.equal(refreshRequests, 1);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(dataDir, { recursive: true, force: true });
  }
});
