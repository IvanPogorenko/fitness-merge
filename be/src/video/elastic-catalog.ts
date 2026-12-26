import type { Client, estypes } from '@elastic/elasticsearch';
import type { VideoEntity } from '../database/entities/video.entity.js';

export interface VideoDocument extends Pick<VideoEntity, 'id' | 'title' | 'status'> {
  publishedAt: string | null;
  // Десятичный bigint с ведущими нулями для числового порядка в keyword.
  sortId: string;
}

const keepAlive = '1m';
const query: estypes.QueryDslQueryContainer = { term: { status: 'published' } };
const sort: estypes.Sort = [{ publishedAt: 'desc' }, { sortId: 'desc' }, { _shard_doc: 'asc' }];

export async function* catalogPages(client: Client, index: string, limit = 20): AsyncGenerator<VideoDocument[]> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new RangeError('Размер страницы должен быть целым числом от 1 до 100');
  }

  const pit = await client.openPointInTime({ index, keep_alive: keepAlive, allow_partial_search_results: false });
  let id = pit.id;
  let after: estypes.SortResults | undefined;
  try {
    while (true) {
      const request: estypes.SearchRequest = {
        pit: { id, keep_alive: keepAlive },
        query,
        sort,
        size: limit,
        allow_partial_search_results: false,
        track_total_hits: false,
        ...(after && { search_after: after }),
      };
      const result: estypes.SearchResponse<VideoDocument> = await client.search<VideoDocument>(request);
      id = result.pit_id ?? id;
      if (result.timed_out || result._shards.failed) throw new Error('Неполная страница Elasticsearch');

      const hits = result.hits.hits;
      if (!hits.length) return;
      after = hits.at(-1)?.sort;
      if (after?.length !== sort.length) throw new Error('В ответе отсутствует полный ключ сортировки');
      yield hits.map((hit) => {
        if (!hit._source) throw new Error('У видео отсутствует _source');
        return hit._source;
      });
      if (hits.length < limit) return;
    }
  } finally {
    await client.closePointInTime({ id });
  }
}
