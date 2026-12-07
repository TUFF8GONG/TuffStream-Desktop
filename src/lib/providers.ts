import { call, episodeUrl, httpJson, jfHeaders, liveUrl, movieUrl, origin, t, type Account, type Kind } from './api';

export type Item = { id: string; name: string; image?: string; cats: string[]; raw: any };
export type Cat = { id: string; name: string };
export type Episode = { id: string; title: string; num: string; duration?: string; url: string };
export type Season = { key: string; eps: Episode[] };
export type SeriesData = { plot?: string; meta?: string; cover?: string; seasons: Season[] };

export interface Provider {
  tabs: Kind[];
  load(kind: Kind): Promise<{ cats: Cat[]; items: Item[] }>;
  /** Canlı yayın ve film için oynatma adresi. */
  url(kind: Kind, item: Item): string;
  series(item: Item): Promise<SeriesData>;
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
        raw: x
      }));
      return { cats, items };
    },
    url(kind, item) {
      return kind === 'live'
        ? liveUrl(acc, item.id)
        : movieUrl(acc, item.id, item.raw.container_extension);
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
              url: episodeUrl(acc, ep.id, ep.container_extension)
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
  /** Sunucu içeriği dönüştürüp HLS verir: tarayıcının açamadığı codec'ler de oynar. */
  const hls = (id: string) =>
    `${o}/Videos/${id}/master.m3u8?` +
    new URLSearchParams({
      MediaSourceId: id, VideoCodec: 'h264', AudioCodec: 'aac,mp3', TranscodingMaxAudioChannels: '2',
      SegmentContainer: 'ts', MinSegments: '1', BreakOnNonKeyFrames: 'true',
      PlaySessionId: crypto.randomUUID().replace(/-/g, ''), api_key: acc.token ?? ''
    });

  return {
    tabs: ['movie', 'series'],
    async load(kind) {
      const r = await get(`/Users/${acc.userId}/Items`, {
        IncludeItemTypes: kind === 'series' ? 'Series' : 'Movie',
        Recursive: 'true', Fields: 'Genres', SortBy: 'SortName', SortOrder: 'Ascending',
        EnableImageTypes: 'Primary'
      });
      const list: any[] = r?.Items ?? [];
      const items: Item[] = list.map((x) => ({
        id: String(x.Id), name: String(x.Name ?? ''),
        image: x.ImageTags?.Primary ? image(x.Id) : undefined,
        cats: x.Genres ?? [], raw: x
      }));
      const genres = [...new Set(items.flatMap((i) => i.cats))].sort((a, b) => a.localeCompare(b));
      return { cats: genres.map((g) => ({ id: g, name: g })), items };
    },
    url(_kind, item) {
      return hls(item.id);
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
          duration: mins ? `${mins} ${t('dk', 'min')}` : undefined, url: hls(e.Id)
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
