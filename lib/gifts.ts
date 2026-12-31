import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { STORAGE_BUCKET, salt } from './env';
import { ApiError } from './http';
import { isOccasionKey, type OccasionKey } from './occasions';
import { supabase } from './supabase';

export const ID_PATTERN = /^[a-f0-9]{24}$/;
export const KEY_PATTERN = /^[a-f0-9]{64}$/;

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_GIFT_JSON_BYTES = 64 * 1024; // once media has moved to Storage
const MAX_OBJECTS_PER_GIFT = 12; // 4 photos + voice + music + cover, with headroom for edits
const MAX_IMAGE_BYTES = 1_000_000;
const MAX_COVER_BYTES = 1_500_000;
const MAX_AUDIO_BYTES = 3.2 * 1024 * 1024;
/** A whole song (a wedding invite's music) goes straight from the browser to Storage through a signed URL. */
export const MAX_SONG_BYTES = 12 * 1024 * 1024;

export type Gift = Record<string, unknown> & {
  name?: unknown;
  occasion?: unknown;
  vibe?: unknown;
  photos?: unknown;
  voice?: unknown;
  musicSrc?: unknown;
};

export type GiftStatus = 'preview' | 'paid';

export interface GiftRow {
  id: string;
  owner_hash: string;
  gift: Gift;
  revision: number;
  expires_at: string | null;
  /** Missing on rows from before the status column existed: those are unlocked. */
  status?: GiftStatus;
  live_days?: number | null;
  paid_at?: string | null;
  /** Set when a report led to the gift being removed. The content and media are wiped at that time. */
  /** When set and still in the future, the public link shows a "not yet" page instead of the gift. */
  opens_at?: string | null;
  taken_down_at?: string | null;
  takedown_reason?: string | null;
}

export const LOCKED_MESSAGE =
  'This gift is not unlocked yet. If it is for you, ask the sender to finish creating it.';

/** A gift is public only once unlocked. Rows without a status predate payments and are unlocked. */
export function isUnlocked(row: Pick<GiftRow, 'status'>): boolean {
  return (row.status ?? 'paid') === 'paid';
}

export function hashSecret(secret: string): string {
  return createHash('sha256').update(`${secret}:${salt()}`).digest('hex');
}

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function assertId(id: string): void {
  if (!ID_PATTERN.test(id)) throw new ApiError(404, 'Gift not found or has been removed.');
}

export function daysFrom(days: unknown, fallback = 30): number {
  return Math.min(Math.max(Math.trunc(Number(days)) || fallback, 1), 365);
}

export function expiryFrom(days: unknown, fallback = 30): string {
  return new Date(Date.now() + daysFrom(days, fallback) * DAY_MS).toISOString();
}

export function inDays(days: number): string {
  return new Date(Date.now() + days * DAY_MS).toISOString();
}

/** The furthest ahead a gift can be scheduled. */
export const MAX_SCHEDULE_DAYS = 120;

/**
 * Reads an optional "open it at" moment from a request. `undefined` means not provided (leave as is),
 * `null` means clear it, a string must be a real time between now and MAX_SCHEDULE_DAYS ahead.
 */
export function parseOpensAt(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(time)) throw new ApiError(400, 'That opening time is not valid.');
  if (time < Date.now() - 60_000) throw new ApiError(400, 'Choose an opening time in the future.');
  if (time > Date.now() + MAX_SCHEDULE_DAYS * 86_400_000) throw new ApiError(400, `Gifts can be scheduled up to ${MAX_SCHEDULE_DAYS} days ahead.`);
  return new Date(time).toISOString();
}

export function isScheduled(row: Pick<GiftRow, 'opens_at'>): boolean {
  return !!row.opens_at && Date.parse(row.opens_at) > Date.now();
}

/** A scheduled gift must still be there when it opens, and for a while after. */
export function liveUntilAfter(expiresAt: string | null, opensAt: string | null | undefined): string | null {
  if (!expiresAt || !opensAt) return expiresAt;
  const floor = Date.parse(opensAt) + 30 * 86_400_000;
  return Date.parse(expiresAt) >= floor ? expiresAt : new Date(floor).toISOString();
}

export function isExpired(expiresAt: string | null): boolean {
  return Boolean(expiresAt) && new Date(expiresAt as string).getTime() < Date.now();
}

/* ---------------------------------------------------------------- database */

export async function findGift(id: string, options: { includeRemoved?: boolean } = {}): Promise<GiftRow | null> {
  // select('*') keeps reads working even before the status migration has been applied.
  const { data, error } = await supabase().from('gifts').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  const row = data as GiftRow | null;
  // A removed gift behaves as if it does not exist, except where a route wants to say "removed".
  if (row?.taken_down_at && !options.includeRemoved) return null;
  return row;
}

/**
 * Unlocks a preview gift: the public link starts working and the link's lifetime starts now.
 * Idempotent, so a webhook delivered twice is harmless. Returns the row, or null if unknown.
 */
export async function markPaid(id: string): Promise<GiftRow | null> {
  const row = await findGift(id);
  if (!row) return null;
  if (isUnlocked(row)) return row;
  const paidAt = new Date().toISOString();
  const { error } = await supabase()
    .from('gifts')
    .update({ status: 'paid', paid_at: paidAt, expires_at: inDays(daysFrom(row.live_days)), updated_at: paidAt })
    .eq('id', id)
    .eq('status', 'preview');
  if (error) throw error;
  return findGift(id);
}

/** Loads a gift only if `key` is its edit key. Wrong key and missing gift look identical. */
export async function findOwnedGift(id: string, key: string): Promise<GiftRow> {
  assertId(id);
  const row = await findGift(id);
  if (!row || !sameHash(row.owner_hash, hashSecret(key))) {
    throw new ApiError(403, 'Incorrect edit key or gift not found.');
  }
  return row;
}

/* -------------------------------------------------------------- validation */

const TEXT_LIMITS: Record<string, number> = {
  name: 40,
  sender: 40,
  message: 1200,
  finalMessage: 500,
  funMessage: 140,
  birthDate: 10,
  topTrait: 40,
  mostPlayed: 40,
};

export function normalizeGift(input: unknown, id: string): Gift {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ApiError(400, 'Invalid gift data provided.');
  }
  const gift: Gift = { ...(input as Gift) };

  for (const [field, max] of Object.entries(TEXT_LIMITS)) {
    if (typeof gift[field] === 'string') gift[field] = (gift[field] as string).slice(0, max);
  }
  if (!String(gift.name ?? '').trim()) throw new ApiError(400, 'Recipient name is required.');

  const occasion = gift.occasion ?? 'birthday';
  if (!isOccasionKey(occasion)) throw new ApiError(400, `Unsupported occasion: ${String(occasion)}`);
  gift.occasion = occasion as OccasionKey;

  if (occasion === 'wedding') normalizeWedding(gift);
  if (occasion === 'iloveyou') {
    gift.words = (Array.isArray(gift.words) ? gift.words : []).filter((w): w is string => typeof w === 'string' && LOVE_WORD_KEYS.includes(w)).slice(0, 16);
    gift.petName = clip(gift.petName, 20);
  }
  if (occasion === 'newyear') {
    gift.promises = (Array.isArray(gift.promises) ? gift.promises : []).slice(0, 12).map((p) => clip(p, 90));
  }
  const start = Math.round(Number(gift.musicStart));
  gift.musicStart = Number.isFinite(start) ? Math.min(900, Math.max(0, start)) : 0;
  if (Array.isArray(gift.photos)) gift.photos = gift.photos.slice(0, 4);
  if (Array.isArray(gift.memories)) gift.memories = gift.memories.slice(0, 3);

  gift.id = id;
  gift.server = true;
  return gift;
}

const clip = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** The languages an "I love you" portrait can be written in (public/legacy/app.js LOVE_WORDS has the words). */
const LOVE_WORD_KEYS = ['en', 'hi', 'bn', 'ta', 'te', 'mr', 'gu', 'pa', 'kn', 'ml', 'ur', 'or', 'fr', 'es', 'ko', 'ja'];

/** A wedding invite: the second name, each side's family (who is inviting), the families line, the city, the wedding date, the hashtag and blessing, and up to eight functions. */
function normalizeWedding(gift: Gift): void {
  gift.partner = clip(gift.partner, 40);
  gift.family1 = clip(gift.family1, 40);
  gift.family2 = clip(gift.family2, 40);
  gift.families = clip(gift.families, 160);
  gift.city = clip(gift.city, 60);
  gift.weddingDate = /^\d{4}-\d{2}-\d{2}$/.test(String(gift.weddingDate ?? '')) ? gift.weddingDate : '';
  const tag = clip(gift.hashtag, 40).replace(/\s+/g, '');
  gift.hashtag = tag && !tag.startsWith('#') ? `#${tag}` : tag;
  gift.blessing = ['shubh', 'ganesh', 'none'].includes(String(gift.blessing)) ? gift.blessing : 'shubh';
  gift.groomFirst = gift.groomFirst === true;
  const events = Array.isArray(gift.events) ? gift.events.slice(0, 8) : [];
  gift.events = events.map((raw) => {
    const e = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const map = clip(e.map, 400);
    return {
      title: clip(e.title, 40),
      date: /^\d{4}-\d{2}-\d{2}$/.test(String(e.date ?? '')) ? e.date : '',
      time: /^\d{2}:\d{2}$/.test(String(e.time ?? '')) ? e.time : '',
      venue: clip(e.venue, 140),
      map: /^https:\/\//.test(map) ? map : '',
      dress: clip(e.dress, 60),
    };
  });
}

export function assertGiftSize(gift: Gift): void {
  if (Buffer.byteLength(JSON.stringify(gift)) > MAX_GIFT_JSON_BYTES) {
    throw new ApiError(413, 'This gift is too large. Remove some text or use shorter media links.');
  }
}

/* ------------------------------------------------------------------ media */

const IMAGE_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const AUDIO_TYPES: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/aac': 'aac',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
  'audio/mp3': 'mp3',
};
const DATA_URI = /^data:([a-z]+\/[a-z0-9.+-]+)(?:;codecs=[A-Za-z0-9.,-]+)?;base64,([A-Za-z0-9+/=]+)$/i;

export function isDataUri(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('data:');
}

export function publicMediaUrl(path: string): string {
  return supabase().storage.from(STORAGE_BUCKET).getPublicUrl(path).data.publicUrl;
}

/** Only URLs that point into this gift's own folder may be stored as its cover. */
export function isOwnMediaUrl(id: string, url: unknown): url is string {
  return typeof url === 'string' && url.startsWith(publicMediaUrl(`gifts/${id}/`));
}

export type MediaKind = 'image' | 'audio' | 'cover';

async function listFolder(id: string): Promise<string[]> {
  const { data, error } = await supabase().storage.from(STORAGE_BUCKET).list(`gifts/${id}`, { limit: 100 });
  if (error) throw error;
  return (data ?? []).map((object) => object.name);
}

/** Decodes a base64 data URI, uploads it to Supabase Storage and returns its public URL. */
export async function storeDataUri(id: string, dataUri: string, kind: MediaKind): Promise<string> {
  const match = DATA_URI.exec(dataUri);
  if (!match) throw new ApiError(400, 'That media file is not in a supported format.');
  const type = match[1].toLowerCase();
  const table = kind === 'audio' ? AUDIO_TYPES : IMAGE_TYPES;
  const extension = table[type];
  if (!extension) {
    throw new ApiError(415, 'That media type is not supported.');
  }

  const bytes = Buffer.from(match[2], 'base64');
  const limit = kind === 'audio' ? MAX_AUDIO_BYTES : kind === 'cover' ? MAX_COVER_BYTES : MAX_IMAGE_BYTES;
  if (bytes.length === 0 || bytes.length > limit) {
    throw new ApiError(413, kind === 'audio' ? 'That audio file is too large.' : 'That image is too large.');
  }

  const name =
    kind === 'cover' ? `cover.${extension}` : `${createHash('sha256').update(bytes).digest('hex').slice(0, 24)}.${extension}`;
  const existing = await listFolder(id);
  if (!existing.includes(name) && existing.length >= MAX_OBJECTS_PER_GIFT) {
    throw new ApiError(409, 'This gift already has the maximum number of media files.');
  }

  const path = `gifts/${id}/${name}`;
  const { error } = await supabase()
    .storage.from(STORAGE_BUCKET)
    .upload(path, bytes, { contentType: type, upsert: true, cacheControl: kind === 'cover' ? '3600' : '31536000' });
  if (error) throw error;
  return publicMediaUrl(path);
}

/**
 * A one-time signed URL the browser uploads a song to directly, so a full track (up to 12 MB) never passes through
 * this server's 4.5 MB request limit. The file lands in the gift's own folder; unused songs are pruned on the next save.
 */
export async function signSongUpload(id: string, type: unknown, size: unknown): Promise<{ uploadUrl: string; url: string }> {
  const mime = String(type ?? '').toLowerCase().split(';')[0];
  const extension = AUDIO_TYPES[mime];
  if (!extension) throw new ApiError(415, 'Use an MP3, M4A, AAC, OGG or WAV song.');
  const bytes = Number(size);
  if (!Number.isFinite(bytes) || bytes <= 0 || bytes > MAX_SONG_BYTES) throw new ApiError(413, 'That song is too large. Use one under 12 MB.');
  const existing = await listFolder(id);
  if (existing.length >= MAX_OBJECTS_PER_GIFT) throw new ApiError(409, 'This gift already has the maximum number of media files.');
  const path = `gifts/${id}/song-${randomBytes(12).toString('hex')}.${extension}`;
  const { data, error } = await supabase().storage.from(STORAGE_BUCKET).createSignedUploadUrl(path);
  if (error || !data) throw error ?? new ApiError(502, 'The song upload could not start. Try again.');
  return { uploadUrl: data.signedUrl, url: publicMediaUrl(path) };
}

/** Moves any embedded data-URI media out of the gift JSON and into Storage. */
export async function offloadEmbeddedMedia(id: string, gift: Gift): Promise<Gift> {
  const next: Gift = { ...gift };
  if (Array.isArray(next.photos)) {
    next.photos = await Promise.all(
      next.photos.map(async (photo: unknown) => {
        const item = photo as { src?: unknown };
        return isDataUri(item?.src) ? { ...item, src: await storeDataUri(id, item.src, 'image') } : photo;
      }),
    );
  }
  if (isDataUri(next.voice)) next.voice = await storeDataUri(id, next.voice, 'audio');
  if (isDataUri(next.musicSrc)) next.musicSrc = await storeDataUri(id, next.musicSrc, 'audio');
  return next;
}

/** Resolves the share-cover URL from either an already-uploaded URL or an image data URI. */
export async function resolveCover(
  id: string,
  body: { cover?: unknown; coverUrl?: unknown },
  sharePreview: boolean,
): Promise<string> {
  if (!sharePreview) return '';
  if (isDataUri(body.cover)) return storeDataUri(id, body.cover, 'cover');
  return isOwnMediaUrl(id, body.coverUrl) ? body.coverUrl : '';
}

/** Deletes stored files that the gift no longer references. */
export async function pruneMedia(id: string, gift: Gift, coverUrl: string): Promise<void> {
  const referenced = JSON.stringify(gift) + coverUrl;
  const stale = (await listFolder(id)).filter((name) => !referenced.includes(name));
  if (stale.length) {
    await supabase()
      .storage.from(STORAGE_BUCKET)
      .remove(stale.map((name) => `gifts/${id}/${name}`));
  }
}

export async function deleteAllMedia(id: string): Promise<void> {
  const names = await listFolder(id);
  if (names.length) {
    await supabase()
      .storage.from(STORAGE_BUCKET)
      .remove(names.map((name) => `gifts/${id}/${name}`));
  }
}
