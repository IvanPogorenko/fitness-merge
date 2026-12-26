import { Client } from '@elastic/elasticsearch';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { catalogPages, type VideoDocument } from './elastic-catalog.js';

const client = new Client({ node: 'http://127.0.0.1:9200' });
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(() => client.close());

function hit(id: string, shard: number) {
  const doc: VideoDocument = {
    id,
    sortId: id.padStart(19, '0'),
    title: 'Йога',
    status: 'published',
    publishedAt: '2026-11-01T10:00:00Z',
  };
  return { _source: doc, sort: [Date.parse(doc.publishedAt!), doc.sortId, shard] };
}

function page(pit_id: string, ...hits: ReturnType<typeof hit>[]) {
  return { pit_id, _shards: { failed: 0 }, hits: { hits } };
}

function mockPit() {
  return vi.spyOn(client.transport, 'request').mockResolvedValueOnce({ id: 'a' });
}

it('передаёт полный sort последнего видео и новый PIT при одинаковых датах', async () => {
  const last = hit('9007199254740993', 4294967297);
  const send = mockPit()
    .mockResolvedValueOnce(page('b', hit('9007199254740994', 1), last))
    .mockResolvedValueOnce(page('c', hit('9', 0)))
    .mockResolvedValueOnce({ succeeded: true });
  const ids = [];
  for await (const docs of catalogPages(client, 'videos', 2)) ids.push(docs.map((d) => d.id));
  expect(ids).toEqual([['9007199254740994', '9007199254740993'], ['9']]);
  const calls = send.mock.calls.map(([request]) => request);
  expect(calls.map((c) => c.path)).toEqual(['/videos/_pit', '/_search', '/_search', '/_pit']);
  const first = {
    pit: { id: 'a', keep_alive: '1m' },
    size: 2,
    track_total_hits: false,
    query: { term: { status: 'published' } },
    sort: [{ publishedAt: 'desc' }, { sortId: 'desc' }, { _shard_doc: 'asc' }],
  };
  expect(calls[1].body).toEqual(first);
  expect(calls[2].body).toEqual({ ...first, pit: { ...first.pit, id: 'b' }, search_after: last.sort });
  expect(calls[3]).toMatchObject({ method: 'DELETE', body: { id: 'c' } });
});

it('закрывает PIT при досрочной остановке', async () => {
  const send = mockPit()
    .mockResolvedValueOnce(page('b', hit('1', 0)))
    .mockResolvedValueOnce({});
  const pages = catalogPages(client, 'videos', 1);
  await pages.next();
  await pages.return(undefined);
  expect(send.mock.calls.at(-1)?.[0]).toMatchObject({ method: 'DELETE', body: { id: 'b' } });
});

it('не выдаёт неполную страницу и закрывает обновлённый PIT', async () => {
  const send = mockPit()
    .mockResolvedValueOnce({ ...page('b'), timed_out: true })
    .mockResolvedValueOnce({});
  await expect(catalogPages(client, 'videos').next()).rejects.toThrow('Неполная');
  expect(send.mock.calls.at(-1)?.[0]).toMatchObject({ method: 'DELETE', body: { id: 'b' } });
});

it('завершает обход пустого каталога без пустой страницы', async () => {
  mockPit().mockResolvedValueOnce(page('b')).mockResolvedValueOnce({});
  expect((await catalogPages(client, 'videos').next()).done).toBe(true);
});
