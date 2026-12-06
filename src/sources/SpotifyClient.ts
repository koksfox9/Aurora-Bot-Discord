import { URL, URLSearchParams } from "node:url";
import type { AppConfig } from "../config.js";
import type { Track } from "../domain/types.js";
import { readJsonFile, writeJsonFileAtomic } from "../utils/fs.js";
import { nonce, stableId } from "../utils/id.js";

interface SpotifyToken {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
}

interface SpotifyTokenFile {
  users: Record<string, SpotifyToken>;
}

interface SpotifyApiTrack {
  id: string;
  name: string;
  duration_ms: number;
  external_urls?: { spotify?: string };
  uri?: string;
  type?: string;
  artists?: Array<{ name: string }>;
  album?: {
    images?: Array<{ url: string; width: number; height: number }>;
  };
}

interface SpotifyPlaylistItem {
  item?: SpotifyApiTrack | null;
  track?: SpotifyApiTrack | null;
}

interface SpotifyPaging<T> {
  items: T[];
  next: string | null;
}

interface SpotifyPlaylist {
  id: string;
  name: string;
  owner?: { display_name?: string };
  tracks?: { total: number };
}

const SPOTIFY_PLAYLIST_ID_PATTERN = /^[A-Za-z0-9]{22}$/;

export class SpotifyClient {
  private static readonly OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
  private static readonly OAUTH_STATE_CLEANUP_INTERVAL_MS = 60 * 1000;
  private appToken?: SpotifyToken;
  private appTokenRequest?: Promise<string>;
  private userTokens: SpotifyTokenFile = { users: {} };
  private readonly userTokenRefreshes = new Map<string, Promise<string>>();
  private initialized = false;
  private readonly oauthStates = new Map<string, { discordUserId: string; expiresAt: number }>();

  constructor(private readonly config: AppConfig) {
    const cleanupTimer = setInterval(
      () => this.removeExpiredOAuthStates(),
      SpotifyClient.OAUTH_STATE_CLEANUP_INTERVAL_MS
    );
    cleanupTimer.unref();
  }

  isConfigured() {
    return Boolean(this.config.spotify.clientId && this.config.spotify.clientSecret && this.config.spotify.redirectUri);
  }

  async init() {
    this.userTokens = await readJsonFile<SpotifyTokenFile>(this.config.data.tokenFile, { users: {} });
    this.initialized = true;
  }

  createAuthorizeUrl(discordUserId: string) {
    this.assertConfigured();
    this.removeExpiredOAuthStates();
    const state = nonce("spotify");
    this.oauthStates.set(state, { discordUserId, expiresAt: Date.now() + SpotifyClient.OAUTH_STATE_TTL_MS });

    const params = new URLSearchParams({
      response_type: "code",
      client_id: this.config.spotify.clientId!,
      scope: "playlist-read-private playlist-read-collaborative user-read-private",
      redirect_uri: this.config.spotify.redirectUri!,
      state
    });

    return `https://accounts.spotify.com/authorize?${params.toString()}`;
  }

  async finishAuthorization(code: string, state: string) {
    this.assertConfigured();
    this.removeExpiredOAuthStates();
    const savedState = this.oauthStates.get(state);
    if (!savedState) throw new Error("Spotify authorization state is missing or expired");
    this.oauthStates.delete(state);

    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: this.config.spotify.redirectUri!
    });

    const json = await this.tokenRequest(body);
    await this.ensureInit();
    this.userTokens.users[savedState.discordUserId] = {
      accessToken: json.access_token,
      refreshToken: json.refresh_token,
      expiresAt: Date.now() + json.expires_in * 1000 - 60000
    };
    await this.save();
    return savedState.discordUserId;
  }

  async listUserPlaylists(discordUserId: string) {
    const token = await this.getUserAccessToken(discordUserId);
    const playlists: SpotifyPlaylist[] = [];
    let next: string | null = "https://api.spotify.com/v1/me/playlists?limit=50";

    while (next) {
      const page: SpotifyPaging<SpotifyPlaylist> = await this.get<SpotifyPaging<SpotifyPlaylist>>(next, token);
      playlists.push(...page.items);
      next = page.next;
    }

    return playlists;
  }

  async playlistTracks(input: string, requestedBy?: string, discordUserId?: string, limit = 100): Promise<Track[]> {
    const playlistId = extractSpotifyPlaylistId(input);
    const token = discordUserId ? await this.getUserAccessToken(discordUserId) : await this.getAppAccessToken();
    const tracks: Track[] = [];
    const market = discordUserId ? "&market=from_token" : "";
    let next: string | null =
      `https://api.spotify.com/v1/playlists/${encodeURIComponent(playlistId)}/items?limit=50${market}`;

    while (next && tracks.length < limit) {
      const page: SpotifyPaging<SpotifyPlaylistItem> = await this.get<SpotifyPaging<SpotifyPlaylistItem>>(next, token);
      for (const item of page.items) {
        const spotifyTrack = item.item ?? item.track;
        if (!spotifyTrack?.id || (spotifyTrack.type && spotifyTrack.type !== "track")) continue;
        tracks.push(this.toTrack(spotifyTrack, playlistId, requestedBy));
        if (tracks.length >= limit) break;
      }
      next = page.next;
    }

    return tracks;
  }

  private toTrack(track: SpotifyApiTrack, playlistId: string | undefined, requestedBy?: string): Track {
    const artists = track.artists?.map((artist) => artist.name).join(", ");
    const title = track.name;
    const query = [artists, title, "official audio"].filter(Boolean).join(" - ");
    const image = track.album?.images?.sort((a, b) => b.width - a.width)[0]?.url;

    return {
      id: stableId(`spotify:${track.id}`, "sp"),
      source: "spotify",
      title,
      artist: artists,
      query,
      webpageUrl: track.external_urls?.spotify,
      thumbnail: image,
      durationMs: track.duration_ms,
      requestedBy,
      spotify: {
        id: track.id,
        uri: track.uri,
        playlistId,
        externalUrl: track.external_urls?.spotify
      },
      addedAt: Date.now()
    };
  }

  private async getUserAccessToken(discordUserId: string) {
    await this.ensureInit();
    const token = this.userTokens.users[discordUserId];
    if (!token) throw new Error("Spotify is not connected for this Discord user. Use /spotify-login first.");
    if (token.expiresAt > Date.now()) return token.accessToken;
    const refreshToken = token.refreshToken;
    if (!refreshToken) throw new Error("Spotify token expired and no refresh token is available.");

    const existingRefresh = this.userTokenRefreshes.get(discordUserId);
    if (existingRefresh) return existingRefresh;

    const refresh = this.refreshUserAccessToken(token, refreshToken);
    this.userTokenRefreshes.set(discordUserId, refresh);
    try {
      return await refresh;
    } finally {
      if (this.userTokenRefreshes.get(discordUserId) === refresh) this.userTokenRefreshes.delete(discordUserId);
    }
  }

  private async refreshUserAccessToken(token: SpotifyToken, refreshToken: string) {
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken
    });

    const json = await this.tokenRequest(body);
    token.accessToken = json.access_token;
    token.refreshToken = json.refresh_token ?? token.refreshToken;
    token.expiresAt = Date.now() + json.expires_in * 1000 - 60000;
    await this.save();
    return token.accessToken;
  }

  private async getAppAccessToken() {
    this.assertConfigured();
    if (this.appToken && this.appToken.expiresAt > Date.now()) return this.appToken.accessToken;

    if (this.appTokenRequest) return this.appTokenRequest;
    const request = this.requestAppAccessToken();
    this.appTokenRequest = request;
    try {
      return await request;
    } finally {
      if (this.appTokenRequest === request) this.appTokenRequest = undefined;
    }
  }

  private async requestAppAccessToken() {
    const body = new URLSearchParams({ grant_type: "client_credentials" });
    const json = await this.tokenRequest(body);
    this.appToken = {
      accessToken: json.access_token,
      expiresAt: Date.now() + json.expires_in * 1000 - 60000
    };
    return this.appToken.accessToken;
  }

  private async tokenRequest(
    body: URLSearchParams
  ): Promise<{ access_token: string; refresh_token?: string; expires_in: number }> {
    this.assertConfigured();
    const auth = Buffer.from(`${this.config.spotify.clientId}:${this.config.spotify.clientSecret}`).toString("base64");
    const response = await this.fetchSpotify("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body
    });

    if (!response.ok) {
      throw new Error(`Spotify token request failed: ${response.status} ${await response.text()}`);
    }

    return (await response.json()) as { access_token: string; refresh_token?: string; expires_in: number };
  }

  private async get<T>(url: string, token: string): Promise<T> {
    const response = await this.fetchSpotify(url, {
      headers: {
        Authorization: `Bearer ${token}`
      }
    });

    if (!response.ok) {
      throw new Error(`Spotify API request failed: ${response.status} ${await response.text()}`);
    }

    return (await response.json()) as T;
  }

  private assertConfigured() {
    if (!this.isConfigured()) {
      throw new Error(
        "Spotify is not configured. Set SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET and SPOTIFY_REDIRECT_URI."
      );
    }
  }

  private removeExpiredOAuthStates(now = Date.now()) {
    for (const [state, entry] of this.oauthStates) {
      if (entry.expiresAt <= now) this.oauthStates.delete(state);
    }
  }

  private async fetchSpotify(url: string, init: RequestInit) {
    try {
      return await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") {
        throw new Error("Spotify nie odpowiedział w ciągu 20 sekund. Spróbuj ponownie.", { cause: error });
      }
      throw error;
    }
  }

  private async ensureInit() {
    if (!this.initialized) await this.init();
  }

  private async save() {
    await writeJsonFileAtomic(this.config.data.tokenFile, this.userTokens);
  }
}

export function extractSpotifyPlaylistId(input: string) {
  const value = input.trim();
  if (SPOTIFY_PLAYLIST_ID_PATTERN.test(value)) return value;

  const uri = /^spotify:playlist:([^:]+)$/i.exec(value);
  if (uri && SPOTIFY_PLAYLIST_ID_PATTERN.test(uri[1])) return uri[1];

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Spotify playlist URL is invalid");
  }
  if (url.hostname.toLowerCase() !== "open.spotify.com") throw new Error("Spotify playlist URL is invalid");

  const parts = url.pathname.split("/").filter(Boolean);
  const index = parts.indexOf("playlist");
  const playlistId = index === -1 ? undefined : parts[index + 1];
  if (!playlistId || !SPOTIFY_PLAYLIST_ID_PATTERN.test(playlistId)) {
    throw new Error("Spotify playlist URL is invalid");
  }
  return playlistId;
}
