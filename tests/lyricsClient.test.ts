import assert from "node:assert/strict";
import test from "node:test";
import type { Track } from "../src/domain/types.js";
import { cleanLyricsMetadata, findLyrics, removeSyncedLyricsTimestamps } from "../src/sources/LyricsClient.js";

const track: Track = {
  id: "track",
  source: "youtube",
  title: "Song Name (Official Music Video)",
  artist: "Artist Name - Topic",
  durationMs: 180_000,
  addedAt: 0
};

test("cleans common YouTube title and artist suffixes before lyric lookup", () => {
  assert.deepEqual(cleanLyricsMetadata("Song Name (Official Music Video)", "Artist Name - Topic"), {
    title: "Song Name",
    artist: "Artist Name"
  });
  assert.deepEqual(cleanLyricsMetadata("Song Name - Official Video", "ArtistVEVO"), {
    title: "Song Name",
    artist: "Artist"
  });
});

test("removes LRC timestamps when only synced lyrics are available", () => {
  assert.equal(
    removeSyncedLyricsTimestamps("[00:01.20]First line\n[01:02:300][01:02.40]Second line"),
    "First line\nSecond line"
  );
});

test("falls back to LRCLIB search after an exact lyric lookup misses", async () => {
  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];
  globalThis.fetch = async (input) => {
    requestedUrls.push(String(input));
    if (requestedUrls.length === 1) return new Response(null, { status: 404 });
    return Response.json([
      { trackName: "Other Song", artistName: "Other Artist", plainLyrics: "wrong", duration: 180 },
      { trackName: "Song Name", artistName: "Artist Name", syncedLyrics: "[00:00.50]Right line", duration: 180 }
    ]);
  };
  try {
    const result = await findLyrics(track);
    assert.equal(requestedUrls.length, 2);
    assert.match(requestedUrls[0], /\/api\/get\?/);
    assert.match(requestedUrls[1], /\/api\/search\?/);
    assert.equal(result?.lyrics, "Right line");
    assert.equal(result?.trackName, "Song Name");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
