import assert from "node:assert/strict";
import test from "node:test";
import { extractSpotifyPlaylistId } from "../src/sources/SpotifyClient.js";

const PLAYLIST_ID = "37i9dQZF1DXcBWIGoYBM5M";

test("accepts a Spotify playlist ID, URI and canonical URL", () => {
  assert.equal(extractSpotifyPlaylistId(PLAYLIST_ID), PLAYLIST_ID);
  assert.equal(extractSpotifyPlaylistId(`spotify:playlist:${PLAYLIST_ID}`), PLAYLIST_ID);
  assert.equal(extractSpotifyPlaylistId(`https://open.spotify.com/playlist/${PLAYLIST_ID}?si=abc`), PLAYLIST_ID);
});

test("rejects invalid Spotify playlist identifiers and URLs", () => {
  for (const value of [
    "short-id",
    `${PLAYLIST_ID}!`,
    `spotify:playlist:${PLAYLIST_ID}:extra`,
    `https://example.com/playlist/${PLAYLIST_ID}`,
    "https://open.spotify.com/playlist/not-a-valid-id"
  ]) {
    assert.throws(() => extractSpotifyPlaylistId(value), /Spotify playlist URL is invalid/);
  }
});
