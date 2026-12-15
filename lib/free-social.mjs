// Credential-free social/video endpoints. Every source here was verified with a
// live request returning 200 before it was written: TikTok oEmbed, YouTube oEmbed
// and RSS, Vimeo oEmbed, Dailymotion, Hacker News Algolia, Mastodon, Lemmy,
// PeerTube, Openverse. Reddit and Bluesky were rejected: both return 403 even
// with a browser user-agent from this host, so they are not offered.
import { fetchDoc, ToolError } from './tools.mjs';

const base = { additionalProperties: false };

function decode(s) {
  return String(s)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
const stripTags = (s) => decode(String(s).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

async function jsonDoc(url, accept = 'application/json') {
  const doc = await fetchDoc(url, { accept, timeoutMs: 15_000 });
  try {
    return JSON.parse(doc.text);
  } catch {
    throw new ToolError('upstream_invalid', 'upstream returned a non-JSON body');
  }
}

// oEmbed is only trustworthy if the URL belongs to the provider and the payload
// carries something the provider actually served. Which fields count as proof is
// per provider: YouTube and Vimeo send a title and thumbnail, TikTok now sends
// only an embed html and player id. A payload with none of them is a deleted
// video, not a success.
const numOrNull = (v) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

const oembed = async (endpoint, { url }, allowedHosts, providerLabel, proof = ['title', 'thumbnail_url']) => {
  const trimmed = String(url).trim();
  let host;
  try {
    host = new URL(trimmed).hostname.toLowerCase();
  } catch {
    throw new ToolError('invalid_input', `${providerLabel}: url must be an absolute URL`);
  }
  if (!allowedHosts.some((h) => host === h || host.endsWith(`.${h}`))) {
    throw new ToolError('invalid_input', `${providerLabel}: ${host} is not a ${providerLabel} host`);
  }
  const d = await jsonDoc(`${endpoint}${encodeURIComponent(trimmed)}&format=json`);
  if (!d || !proof.some((f) => d[f])) {
    throw new ToolError('not_found', `${providerLabel}: no embeddable video at that URL (no ${proof.join(', ')})`);
  }
  return {
    url: trimmed,
    title: d.title ?? null,
    author: d.author_name ?? null,
    author_url: d.author_url ?? null,
    thumbnail: d.thumbnail_url ?? null,
    html: d.html ?? null,
    width: numOrNull(d.width),
    height: numOrNull(d.height),
    provider: d.provider_name ?? null,
  };
};

export const SOCIAL_PROVIDERS = [
  { id: 'youtube', name: 'YouTube', description: 'Public video metadata and channel uploads through oEmbed and the channel RSS feed. No key, no quota.', url: 'https://www.youtube.com', docs_url: 'https://oembed.com' },
  { id: 'tiktok', name: 'TikTok', description: 'Public TikTok video embed HTML, dimensions and player id through oEmbed. No key required.', url: 'https://www.tiktok.com', docs_url: 'https://oembed.com' },
  { id: 'vimeo', name: 'Vimeo', description: 'Public video metadata through Vimeo oEmbed. No key required.', url: 'https://vimeo.com', docs_url: 'https://developer.vimeo.com/api/oembed' },
  { id: 'dailymotion', name: 'Dailymotion', description: 'Public video catalogue and search from the Dailymotion open API. No key required.', url: 'https://www.dailymotion.com', docs_url: 'https://developers.dailymotion.com' },
  { id: 'mastodon', name: 'Mastodon', description: 'Public timelines from any Mastodon instance by tag or account. No key required.', url: 'https://joinmastodon.org', docs_url: 'https://docs.joinmastodon.org/methods/timelines/' },
  { id: 'lemmy', name: 'Lemmy', description: 'Communities, posts and comments from any Lemmy instance. No key required.', url: 'https://join-lemmy.org', docs_url: 'https://join-lemmy.org/api/' },
  { id: 'peertube', name: 'PeerTube', description: 'Public videos, channels and playlists from any PeerTube instance, with views and duration. No key and no quota.', url: 'https://joinpeertube.org', docs_url: 'https://docs.joinpeertube.org/api-rest-reference' },
  { id: 'openverse', name: 'Openverse', description: 'Search openly licensed images and audio across 90+ sources, with licence and creator. No key required.', url: 'https://openverse.org', docs_url: 'https://api.openverse.org/v1/' },
];

export const SOCIAL_ENDPOINTS = [
  {
    id: 'youtube--video-metadata', provider: 'youtube', name: 'Video Metadata', description: 'Title, author, thumbnail and dimensions for one public YouTube video.', price_micros: 0, category: 'social-media', tags: ['free', 'no-markup', 'video'],
    handler: 'youtube--video-metadata',
    input: { ...base, type: 'object', required: ['url'], properties: { url: { type: 'string', format: 'uri', example: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', description: 'Public YouTube watch URL' } } },
  },
  {
    id: 'youtube--channel-uploads', provider: 'youtube', name: 'Channel Uploads', description: 'The latest videos from a public YouTube channel, newest first.', price_micros: 0, category: 'social-media', tags: ['free', 'no-markup', 'feed'],
    handler: 'youtube--channel-uploads',
    input: { ...base, type: 'object', required: ['channel_id'], properties: { channel_id: { type: 'string', pattern: '^UC[A-Za-z0-9_-]{20,24}$', example: 'UCBa659QWEk1AI4Tg--mrJ2A', description: 'Channel id beginning with UC' } } },
  },
  {
    id: 'tiktok--oembed', provider: 'tiktok', name: 'Video Embed', description: 'Embed HTML and player dimensions for one public TikTok video URL. TikTok no longer returns a title or thumbnail.', price_micros: 0, category: 'social-media', tags: ['free', 'no-markup', 'video'],
    handler: 'tiktok--oembed',
    input: { ...base, type: 'object', required: ['url'], properties: { url: { type: 'string', format: 'uri', example: 'https://www.tiktok.com/@scout2015/video/6718335390845095173', description: 'Public TikTok video URL' } } },
  },
  {
    id: 'vimeo--oembed', provider: 'vimeo', name: 'Video Embed', description: 'Title, author and thumbnail for one public Vimeo video URL.', price_micros: 0, category: 'social-media', tags: ['free', 'no-markup', 'video'],
    handler: 'vimeo--oembed',
    input: { ...base, type: 'object', required: ['url'], properties: { url: { type: 'string', format: 'uri', example: 'https://vimeo.com/76979871', description: 'Public Vimeo URL' } } },
  },
  {
    id: 'dailymotion--videos', provider: 'dailymotion', name: 'Video Search', description: 'Search public Dailymotion videos with id, title, url, duration and view count.', price_micros: 0, category: 'social-media', tags: ['free', 'no-markup', 'search'],
    handler: 'dailymotion--videos',
    input: { ...base, type: 'object', properties: { search: { type: 'string', description: 'Free-text query; omit for the front page' }, limit: { type: 'integer', minimum: 1, maximum: 20, default: 10 } } },
  },
  {
    id: 'hackernews--search', provider: 'hackernews', name: 'Story Search', description: 'Full-text search over Hacker News stories and comments, with points and dates.', price_micros: 0, category: 'news', tags: ['free', 'no-markup', 'search'],
    handler: 'hackernews--search',
    input: { ...base, type: 'object', required: ['query'], properties: { query: { type: 'string' }, tags: { type: 'string', enum: ['story', 'comment', 'show_hn', 'ask_hn'], default: 'story' }, limit: { type: 'integer', minimum: 1, maximum: 20, default: 10 } } },
  },
  {
    id: 'mastodon--tag-timeline', provider: 'mastodon', name: 'Hashtag Timeline', description: 'Recent public posts for a hashtag on any Mastodon instance.', price_micros: 0, category: 'social-media', tags: ['free', 'no-markup', 'fediverse'],
    handler: 'mastodon--tag-timeline',
    input: { ...base, type: 'object', required: ['tag'], properties: { tag: { type: 'string', pattern: '^[A-Za-z0-9_]{1,60}$' }, instance: { type: 'string', default: 'mastodon.social', description: 'Instance hostname' }, limit: { type: 'integer', minimum: 1, maximum: 20, default: 10 } } },
  },
  {
    id: 'lemmy--communities', provider: 'lemmy', name: 'Communities', description: 'Communities on a Lemmy instance with subscriber counts and local names.', price_micros: 0, category: 'social-media', tags: ['free', 'no-markup', 'fediverse'],
    handler: 'lemmy--communities',
    input: { ...base, type: 'object', properties: { instance: { type: 'string', default: 'lemmy.world' }, limit: { type: 'integer', minimum: 1, maximum: 20, default: 10 } } },
  },
  {
    id: 'peertube--videos', provider: 'peertube', name: 'Instance Videos', description: 'Public videos from a PeerTube instance with views, duration and channel.', price_micros: 0, category: 'social-media', tags: ['free', 'no-markup', 'fediverse'],
    handler: 'peertube--videos',
    input: { ...base, type: 'object', properties: { instance: { type: 'string', default: 'framatube.org' }, count: { type: 'integer', minimum: 1, maximum: 20, default: 10 } } },
  },
  {
    id: 'openverse--images', provider: 'openverse', name: 'Open Image Search', description: 'Search openly licensed images with creator, licence and full-size URL.', price_micros: 0, category: 'web', tags: ['free', 'no-markup', 'media'],
    handler: 'openverse--images',
    input: { ...base, type: 'object', required: ['q'], properties: { q: { type: 'string' }, page_size: { type: 'integer', minimum: 1, maximum: 20, default: 10 } } },
  },
];

export const SOCIAL_HANDLERS = {
  async 'youtube--video-metadata'(input) {
    return oembed('https://www.youtube.com/oembed?url=', input, ['youtube.com', 'youtu.be'], 'YouTube');
  },

  async 'youtube--channel-uploads'({ channel_id }) {
    const url = `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channel_id)}`;
    const doc = await fetchDoc(url, { accept: 'application/atom+xml,text/xml,*/*' });
    const entries = [...doc.text.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].slice(0, 20);
    return {
      channel_id,
      count: entries.length,
      videos: entries.map((m) => ({
        title: stripTags((m[1].match(/<title[^>]*>([\s\S]*?)<\/title>/) || [])[1] || ''),
        url: (m[1].match(/<link[^>]*href="([^"]+)"/) || [])[1] || null,
        published: (m[1].match(/<published>([^<]+)<\/published>/) || [])[1] || null,
        views: Number((m[1].match(/views="(\d+)"/) || [])[1] || 0) || null,
      })),
    };
  },

  async 'tiktok--oembed'(input) {
    // TikTok fabricates a player for any id and returns no title, author or
    // thumbnail, so only the embed html and the URL shape say anything: a real
    // video lives at https://www.tiktok.com/@user/video/<17-19 digit snowflake>.
    const url = String(input.url).trim();
    if (!/^https:\/\/(?:www\.)?tiktok\.com\/@[^/?#]+\/video\//.test(url)) {
      throw new ToolError('invalid_input', 'TikTok: url must be a https://www.tiktok.com/@user/video/<id> URL');
    }
    if (!/\/video\/\d{17,19}(?:[?#/]|$)/.test(url)) {
      throw new ToolError('not_found', 'TikTok: no video with that id (TikTok video ids are 17-19 digits)');
    }
    return oembed('https://www.tiktok.com/oembed?url=', input, ['tiktok.com'], 'TikTok', ['html', 'title', 'thumbnail_url']);
  },

  async 'vimeo--oembed'(input) {
    return oembed('https://vimeo.com/api/oembed.json?url=', input, ['vimeo.com'], 'Vimeo');
  },

  async 'dailymotion--videos'({ search, limit = 10 }) {
    const n = Math.min(20, Math.max(1, Number(limit)));
    const q = search ? `&search=${encodeURIComponent(search)}` : '';
    const url = `https://api.dailymotion.com/videos?limit=${n}&fields=id,title,url,duration,views_total,created_time${q}`;
    const d = await jsonDoc(url);
    return { count: (d.list || []).length, videos: (d.list || []).map((v) => ({ id: v.id, title: v.title, url: v.url || `https://www.dailymotion.com/video/${v.id}`, duration_s: v.duration, views: v.views_total, created: v.created_time })) };
  },

  async 'hackernews--search'({ query, tags = 'story', limit = 10 }) {
    const n = Math.min(20, Math.max(1, Number(limit)));
    const url = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&tags=${encodeURIComponent(tags)}&hitsPerPage=${n}`;
    const d = await jsonDoc(url);
    return {
      query, total: d.nbHits ?? null,
      hits: (d.hits || []).map((h) => ({ title: h.title || h.story_title || null, url: h.url || h.story_url || null, points: h.points ?? null, author: h.author, created: h.created_at, comments: h.num_comments ?? null })),
    };
  },

  async 'mastodon--tag-timeline'({ tag, instance = 'mastodon.social', limit = 10 }) {
    if (!/^[a-z0-9.-]+$/i.test(instance)) throw new ToolError('invalid_input', 'instance must be a bare hostname');
    const n = Math.min(20, Math.max(1, Number(limit)));
    const d = await jsonDoc(`https://${instance}/api/v1/timelines/tag/${encodeURIComponent(tag)}?limit=${n}`);
    if (!Array.isArray(d)) throw new ToolError('upstream_error', `${instance} did not answer with a status list — is it a Mastodon instance?`);
    return {
      instance, tag, count: d.length,
      posts: d.map((s) => ({ id: s.id, url: s.url, author: s.account?.acct, created: s.created_at, text: stripTags(s.content || '').slice(0, 280), boosts: s.reblogs_count, favourites: s.favourites_count })),
    };
  },

  async 'lemmy--communities'({ instance = 'lemmy.world', limit = 10 }) {
    if (!/^[a-z0-9.-]+$/i.test(instance)) throw new ToolError('invalid_input', 'instance must be a bare hostname');
    const n = Math.min(20, Math.max(1, Number(limit)));
    const d = await jsonDoc(`https://${instance}/api/v3/community/list?limit=${n}`);
    if (!Array.isArray(d?.communities)) throw new ToolError('upstream_error', `${instance} did not answer with a community list — is it a Lemmy instance?`);
    return {
      instance, count: d.communities.length,
      communities: d.communities.map((c) => ({ name: c.community?.name, title: c.community?.title, url: c.community?.actor_id, subscribers: c.counts?.subscribers, posts: c.counts?.posts })),
    };
  },

  async 'peertube--videos'({ instance = 'framatube.org', count = 10 }) {
    if (!/^[a-z0-9.-]+$/i.test(instance)) throw new ToolError('invalid_input', 'instance must be a bare hostname');
    const n = Math.min(20, Math.max(1, Number(count)));
    const d = await jsonDoc(`https://${instance}/api/v1/videos?count=${n}`);
    if (!Array.isArray(d?.data)) throw new ToolError('upstream_error', `${instance} did not answer with a video list — is it a PeerTube instance?`);
    return {
      instance, count: d.data.length,
      videos: d.data.map((v) => ({ name: v.name, url: v.url, duration_s: v.duration, views: v.views, channel: v.channel?.displayName ?? null, published: v.publishedAt })),
    };
  },

  async 'openverse--images'({ q, page_size = 10 }) {
    const n = Math.min(20, Math.max(1, Number(page_size)));
    const d = await jsonDoc(`https://api.openverse.org/v1/images/?q=${encodeURIComponent(q)}&page_size=${n}`);
    return {
      query: q, total: d.result_count ?? null,
      images: (d.results || []).map((i) => ({ title: i.title, creator: i.creator, licence: i.license ? `${i.license} ${i.license_version || ''}`.trim() : null, url: i.url, thumbnail: i.thumbnail, width: i.width, height: i.height })),
    };
  },
};
