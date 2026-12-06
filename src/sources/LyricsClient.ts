import type { Track } from "../domain/types.js";

const API_BASE_URL = "https://lrclib.net/api";
const USER_AGENT = "Aurora Music Bot/0.1.0 (https://github.com/koksfox9/Aurora-Bot-Discord)";

export interface LyricsResult {
  trackName: string;
  artistName: string;
  lyrics: string;
  instrumental: boolean;
}

interface LyricsMetadata {
  title: string;
  artist: string;
}

export async function findLyrics(track: Track): Promise<LyricsResult | null> {
  const metadata = cleanLyricsMetadata(track.title, track.artist);
  if (!metadata.artist) return null;

  const durationSeconds = Math.round((track.durationMs ?? 0) / 1000);
  const getParams = new URLSearchParams({ track_name: metadata.title, artist_name: metadata.artist });
  if (durationSeconds >= 1 && durationSeconds <= 3600) getParams.set("duration", String(durationSeconds));

  const exactResponse = await requestLyrics(`/get?${getParams}`);
  if (exactResponse.status !== 404) return parseResponse(exactResponse, metadata);

  const searchParams = new URLSearchParams({ track_name: metadata.title, artist_name: metadata.artist });
  const searchResponse = await requestLyrics(`/search?${searchParams}`);
  const records = await parseSearchResponse(searchResponse);
  return selectBestResult(records, metadata, durationSeconds);
}

export function cleanLyricsMetadata(title: string, artist?: string): LyricsMetadata {
  const cleanedTitle = cleanTitle(title);
  const cleanedArtist = cleanArtist(artist ?? "");
  return { title: cleanedTitle || title.trim(), artist: cleanedArtist || artist?.trim() || "" };
}

export function removeSyncedLyricsTimestamps(lyrics: string) {
  return lyrics
    .replace(/\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function requestLyrics(path: string) {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(8_000)
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new Error("Wyszukiwanie tekstu trwało zbyt długo. Spróbuj ponownie.", { cause: error });
    }
    throw new Error("Nie można połączyć się z usługą tekstów.", { cause: error });
  }
  if (response.status === 429) {
    throw new Error("Wyszukiwanie tekstów jest chwilowo ograniczone. Spróbuj ponownie później.");
  }
  if (!response.ok && response.status !== 404) throw new Error("Usługa tekstów jest chwilowo niedostępna.");
  return response;
}

async function parseResponse(response: Response, fallback: LyricsMetadata): Promise<LyricsResult | null> {
  if (response.status === 404) return null;
  return parseRecord(await parseJson(response), fallback);
}

async function parseSearchResponse(response: Response): Promise<Record<string, unknown>[]> {
  if (response.status === 404) return [];
  const value = await parseJson(response);
  if (!Array.isArray(value)) throw new Error("Usługa tekstów zwróciła nieprawidłową odpowiedź.");
  return value.filter((record): record is Record<string, unknown> => Boolean(record) && typeof record === "object");
}

async function parseJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new Error("Usługa tekstów zwróciła nieprawidłową odpowiedź.");
  }
}

function selectBestResult(records: Record<string, unknown>[], metadata: LyricsMetadata, durationSeconds: number) {
  const ranked = records
    .map((record) => ({ result: parseRecord(record, metadata), score: matchScore(record, metadata, durationSeconds) }))
    .filter((entry): entry is { result: LyricsResult; score: number } => entry.result !== null)
    .sort((a, b) => b.score - a.score);
  return ranked[0]?.result ?? null;
}

function parseRecord(value: unknown, fallback: LyricsMetadata): LyricsResult | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const metadata = cleanLyricsMetadata(
    typeof record.trackName === "string" ? record.trackName : fallback.title,
    typeof record.artistName === "string" ? record.artistName : fallback.artist
  );
  const plainLyrics = typeof record.plainLyrics === "string" ? record.plainLyrics.trim() : "";
  const syncedLyrics = typeof record.syncedLyrics === "string" ? removeSyncedLyricsTimestamps(record.syncedLyrics) : "";

  return {
    trackName: metadata.title,
    artistName: metadata.artist,
    lyrics: plainLyrics || syncedLyrics,
    instrumental: record.instrumental === true
  };
}

function matchScore(record: Record<string, unknown>, metadata: LyricsMetadata, durationSeconds: number) {
  const title = normalize(typeof record.trackName === "string" ? record.trackName : "");
  const artist = normalize(typeof record.artistName === "string" ? record.artistName : "");
  const requestedTitle = normalize(metadata.title);
  const requestedArtist = normalize(metadata.artist);
  let score =
    title === requestedTitle ? 100 : title.includes(requestedTitle) || requestedTitle.includes(title) ? 40 : 0;
  score +=
    artist === requestedArtist ? 80 : artist.includes(requestedArtist) || requestedArtist.includes(artist) ? 30 : 0;
  if (typeof record.duration === "number" && durationSeconds > 0)
    score += Math.max(0, 20 - Math.abs(record.duration - durationSeconds));
  return score;
}

function cleanTitle(value: string) {
  return value
    .replace(/\s*[[()][^\])]*(?:official|vevo|lyrics?)[^\])]*[\])]/gi, "")
    .replace(/\s*(?:[-–—|]\s*)?(?:official\s+)?(?:music\s+)?(?:video|audio|visualizer|lyric\s+video|lyrics)\s*$/gi, "")
    .trim();
}

function cleanArtist(value: string) {
  return value
    .replace(/\s*-\s*topic\s*$/i, "")
    .replace(/\s*vevo\s*$/i, "")
    .replace(/\s*[-–—]\s*$/, "")
    .trim();
}

function normalize(value: string) {
  return value
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}
