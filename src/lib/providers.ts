import { call, deviceId, episodeUrl, httpJson, jfHeaders, liveUrl, movieUrl, origin, t, type Account, type Kind } from './api';

/** Oynatma kaynağı: düz adres ya da (Jellyfin gibi) önce sunucudan hazırlanan adres + kapatılınca çağrılacak temizlik. */
export type Track = { id: number; label: string };
export type Resolved = {
  url: string; stop?: () => Promise<void> | void;
  /** Jellyfin: ses ve altyazı akışları; ses değişince yeni oynatma adresi alınır, altyazı .vtt olarak gelir. */
  audio?: Track[]; audioSel?: number; subs?: Track[];
  subUrl?: (index: number) => string;
  reselect?: (audio: number) => Promise<Resolved>;
};
export type Source = string | (() => Promise<Resolved>);
export type Item = { id: string; name: string; image?: string; cats: string[]; added: number; imdb?: string; raw: any };
export type Cat = { id: string; name: string };
export type Episode = { id: string; title: string; num: string; duration?: string; url: Source; dl?: string };
export type Season = { key: string; eps: Episode[] };
export type SeriesData = { plot?: string; meta?: string; cover?: string; seasons: Season[] };

export interface Provider {
  tabs: Kind[];
  load(kind: Kind): Promise<{ cats: Cat[]; items: Item[] }>;
  /** Canlı yayın ve film için oynatma adresi. */
  url(kind: Kind, item: Item): Source;
  series(item: Item): Promise<SeriesData>;
  /** İndirilebilir doğrudan dosya adresi (canlı yayın için yok). */
  dl?(kind: Kind, item: Item): string | null;
  /** Hesap silinirken sunucudaki oturumu kapatır (varsa). */
  logout?(): Promise<void>;
}

export function makeProvider(acc: Account): Provider {
  return acc.type === 'jellyfin' ? jellyfin(acc) : xtream(acc);
}

function xtream(acc: Account): Provider {
  return {
    tabs: ['live', 'movie', 'series'],
    async load(kind) {
      const act = {
        live: ['get_live_categories', 'get_live_streams'],
        movie: ['get_vod_categories', 'get_vod_streams'],
        series: ['get_series_categories', 'get_series']
      }[kind];
      const [c, s] = await Promise.all([call(acc, act[0]), call(acc, act[1])]);
      const cats: Cat[] = (Array.isArray(c) ? c : []).map((x: any) => ({
        id: String(x.category_id), name: String(x.category_name ?? '')
      }));
      const items: Item[] = (Array.isArray(s) ? s : []).map((x: any) => ({
        id: String(x.stream_id ?? x.series_id),
        name: String(x.name ?? ''),
        image: x.stream_icon || x.cover || undefined,
        cats: [String(x.category_id)],
        added: (Number(x.added) || 0) * 1000,
        raw: x
      }));
      return { cats, items };
    },
    url(kind, item) {
      return kind === 'live'
        ? liveUrl(acc, item.id)
        : movieUrl(acc, item.id, item.raw.container_extension);
    },
    dl(kind, item) {
      return kind === 'movie' ? movieUrl(acc, item.id, item.raw.container_extension) : null;
    },
    async series(item) {
      const r = await call(acc, 'get_series_info', { series_id: item.id });
      const info = r?.info ?? {};
      const e = r?.episodes ?? {};
      const groups: { key: string; list: any[] }[] = Array.isArray(e)
        ? e.map((list: any, i: number) => ({ key: String(i + 1), list: Array.isArray(list) ? list : [] }))
        : Object.keys(e).map((k) => ({ key: k, list: Array.isArray(e[k]) ? e[k] : [] }));
      groups.sort((a, b) => Number(a.key) - Number(b.key));
      return {
        plot: info.plot,
        meta: [info.genre, info.releaseDate].filter(Boolean).join(' · '),
        cover: info.cover,
        seasons: groups
          .filter((g) => g.list.length)
          .map((g) => ({
            key: g.key,
            eps: g.list.map((ep: any) => ({
              id: String(ep.id),
              title: String(ep.title ?? ''),
              num: String(ep.episode_num ?? ''),
              duration: ep.info?.duration,
              url: episodeUrl(acc, ep.id, ep.container_extension),
              dl: episodeUrl(acc, ep.id, ep.container_extension)
            }))
          }))
      };
    }
  };
}

function jellyfin(acc: Account): Provider {
  const o = origin(acc.server);
  const get = (path: string, q: Record<string, string> = {}) =>
    httpJson('GET', `${o}${path}?${new URLSearchParams(q)}`, jfHeaders(acc.token));
  const image = (id: string) =>
    `${o}/Items/${id}/Images/Primary?maxWidth=360&quality=85&api_key=${encodeURIComponent(acc.token ?? '')}`;
  const token = acc.token ?? '';
  /** Yedek: PlaybackInfo alınamazsa doğrudan HLS adresi. */
  const hlsFallback = (id: string) =>
    `${o}/Videos/${id}/master.m3u8?` +
    new URLSearchParams({
      DeviceId: deviceId(), MediaSourceId: id, VideoCodec: 'h264', AudioCodec: 'aac,mp3', TranscodingMaxAudioChannels: '2',
      SegmentContainer: 'ts', MinSegments: '1', BreakOnNonKeyFrames: 'true',
      PlaySessionId: crypto.randomUUID().replace(/-/g, ''), api_key: token
    });

  /** Tarayıcıda oynayacak profil: her şey H.264/AAC HLS'ye dönüştürülür (HEVC, MKV, AC3 vb. dahil). */
  const profile = {
    Name: 'TuffStream Desktop', MaxStreamingBitrate: 120000000,
    DirectPlayProfiles: [],
    TranscodingProfiles: [{
      Container: 'ts', Type: 'Video', AudioCodec: 'aac,mp3', VideoCodec: 'h264', Context: 'Streaming',
      Protocol: 'hls', MaxAudioChannels: '2', MinSegments: '1', BreakOnNonKeyFrames: true
    }],
    CodecProfiles: [], SubtitleProfiles: [{ Format: 'vtt', Method: 'External' }]
  };

  /** Oturumu kapatır ve sunucudaki dönüştürmeyi durdurur (yoksa sunucu bir süre çalışmaya devam eder). */
  async function stopPlayback(id: string, msId: string, playSession: string) {
    const h = jfHeaders(token);
    await httpJson('POST', `${o}/Sessions/Playing/Stopped`, h, {
      ItemId: id, MediaSourceId: msId, PlaySessionId: playSession, PositionTicks: 0
    }).catch(() => {});
    await httpJson('DELETE', `${o}/Videos/ActiveEncodings?${new URLSearchParams({ deviceId: deviceId(), playSessionId: playSession })}`, h)
      .catch(() => {});
  }

  /** Özgün dosyayı indirir (sunucuda indirme izni gerekir). */
  const downloadUrl = (id: string) => `${o}/Items/${id}/Download?api_key=${encodeURIComponent(token)}`;

  /** PlaybackInfo alır; seçilen ses akışına (varsa) göre dönüştürme adresi üretir. */
  async function fetchInfo(id: string, audio?: number) {
    const q: Record<string, string> = {
      UserId: acc.userId ?? '', StartTimeTicks: '0', IsPlayback: 'true', AutoOpenLiveStream: 'true',
      MaxStreamingBitrate: '120000000'
    };
    if (audio != null) q.AudioStreamIndex = String(audio);
    const info = await httpJson('POST', `${o}/Items/${id}/PlaybackInfo?${new URLSearchParams(q)}`, jfHeaders(token), { DeviceProfile: profile });
    const ms = info?.MediaSources?.[0];
    if (!ms) throw new Error('no media source');
    const msId = String(ms.Id ?? id);
    const ps = String(info?.PlaySessionId ?? crypto.randomUUID().replace(/-/g, ''));
    let url: string;
    const rel: string | undefined = ms.TranscodingUrl;
    if (rel) {
      url = /^https?:/i.test(rel) ? rel : o + (rel.startsWith('/') ? '' : '/') + rel;
      if (!/api_key=/i.test(url)) url += (url.includes('?') ? '&' : '?') + 'api_key=' + encodeURIComponent(token);
    } else {
      url = `${o}/Videos/${id}/stream?static=true&MediaSourceId=${msId}&api_key=${encodeURIComponent(token)}`;
    }
    return { ms, msId, ps, url };
  }

  const resolve = (id: string): Source => async () => {
    try {
      let cur = await fetchInfo(id);
      const streams: any[] = cur.ms.MediaStreams ?? [];
      const audio: Track[] = streams.filter((x) => x.Type === 'Audio')
        .map((x) => ({ id: Number(x.Index), label: String(x.DisplayTitle || x.Language || `#${x.Index}`) }));
      const subStreams = streams.filter((x) => x.Type === 'Subtitle' && (x.DeliveryUrl || x.IsTextSubtitleStream));
      const subs: Track[] = subStreams.map((x) => ({ id: Number(x.Index), label: String(x.DisplayTitle || x.Language || `#${x.Index}`) }));
      const subUrl = (idx: number) => {
        const x = subStreams.find((z) => Number(z.Index) === idx);
        let u: string = x?.DeliveryUrl ? (/^https?:/i.test(x.DeliveryUrl) ? x.DeliveryUrl : o + (x.DeliveryUrl.startsWith('/') ? '' : '/') + x.DeliveryUrl)
          : `${o}/Videos/${id}/${cur.msId}/Subtitles/${idx}/0/Stream.vtt`;
        if (!/api_key=/i.test(u)) u += (u.includes('?') ? '&' : '?') + 'api_key=' + encodeURIComponent(token);
        return u;
      };
      const make = (audioSel: number | undefined): Resolved => ({
        url: cur.url, stop: () => stopPlayback(id, cur.msId, cur.ps),
        audio, audioSel, subs, subUrl,
        reselect: async (a: number) => {
          const old = cur;
          const next = await fetchInfo(id, a);
          cur = next;
          void stopPlayback(id, old.msId, old.ps);
          return make(a);
        }
      });
      return make(cur.ms.DefaultAudioStreamIndex != null ? Number(cur.ms.DefaultAudioStreamIndex) : audio[0]?.id);
    } catch {
      return { url: hlsFallback(id) };
    }
  };

  return {
    tabs: ['movie', 'series'],
    async load(kind) {
      const r = await get(`/Users/${acc.userId}/Items`, {
        IncludeItemTypes: kind === 'series' ? 'Series' : 'Movie',
        Recursive: 'true', Fields: 'Genres,DateCreated,ProviderIds', SortBy: 'SortName', SortOrder: 'Ascending',
        EnableImageTypes: 'Primary'
      });
      const list: any[] = r?.Items ?? [];
      const items: Item[] = list.map((x) => ({
        id: String(x.Id), name: String(x.Name ?? ''),
        image: x.ImageTags?.Primary ? image(x.Id) : undefined,
        cats: x.Genres ?? [], added: Date.parse(x.DateCreated ?? '') || 0, imdb: x.ProviderIds?.Imdb || undefined, raw: x
      }));
      const genres = [...new Set(items.flatMap((i) => i.cats))].sort((a, b) => a.localeCompare(b));
      return { cats: genres.map((g) => ({ id: g, name: g })), items };
    },
    url(_kind, item) {
      return resolve(item.id);
    },
    dl(kind, item) {
      return kind === 'movie' ? downloadUrl(item.id) : null;
    },
    async logout() {
      await httpJson('POST', `${o}/Sessions/Logout`, jfHeaders(token)).catch(() => {});
    },
    async series(item) {
      const [d, eps] = await Promise.all([
        get(`/Users/${acc.userId}/Items/${item.id}`),
        get(`/Shows/${item.id}/Episodes`, { UserId: acc.userId ?? '', Fields: 'Overview' })
      ]);
      const by = new Map<number, Episode[]>();
      for (const e of eps?.Items ?? []) {
        const s = Number(e.ParentIndexNumber ?? 0);
        const mins = e.RunTimeTicks ? Math.round(e.RunTimeTicks / 600000000) : 0;
        const list = by.get(s) ?? [];
        list.push({
          id: String(e.Id), title: String(e.Name ?? ''), num: String(e.IndexNumber ?? ''),
          duration: mins ? `${mins} ${t('dk', 'min')}` : undefined, url: resolve(String(e.Id)), dl: downloadUrl(String(e.Id))
        });
        by.set(s, list);
      }
      return {
        plot: d?.Overview,
        meta: [(d?.Genres ?? []).join(', '), d?.ProductionYear].filter(Boolean).join(' · '),
        cover: item.image,
        seasons: [...by.entries()].sort((a, b) => a[0] - b[0]).map(([k, eps]) => ({ key: String(k), eps }))
      };
    }
  };
}
