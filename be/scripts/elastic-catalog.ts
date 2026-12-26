import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, errors, type estypes } from '@elastic/elasticsearch';
import { catalogPages, type VideoDocument } from '../src/video/elastic-catalog.js';

const count = 10005;
const index = 'lr4-videos-' + randomUUID();
const client = new Client({ node: process.env.ELASTICSEARCH_URL ?? 'http://127.0.0.1:9200' });

function video(n: number, status: VideoDocument['status'] = 'published'): VideoDocument {
  const id = String(n);
  return {
    id,
    sortId: id.padStart(19, '0'),
    title: 'Тренировка ' + id,
    status,
    publishedAt: status === 'draft' ? null : '2026-11-01T10:00:00Z',
  };
}

async function demo() {
  await client.indices.create({
    index,
    settings: { number_of_shards: 2, number_of_replicas: 0 },
    mappings: {
      properties: {
        status: { type: 'keyword' },
        publishedAt: { type: 'date' },
        sortId: { type: 'keyword' },
      },
    },
  });
  try {
    const docs = Array.from({ length: count }, (_, i) => video(i + 1));
    docs.push(video(count + 1, 'draft'), video(count + 2, 'hidden'));
    const request: estypes.BulkRequest<VideoDocument> = {
      index,
      refresh: true,
      operations: docs.flatMap((doc) => [{ index: { _id: doc.id } }, doc]),
    };
    const result = await client.bulk<VideoDocument>(request);
    assert.equal(result.errors, false, 'Ошибка загрузки видео');

    await assert.rejects(
      client.search<VideoDocument>({ index, from: 10000, size: 100, query: { term: { status: 'published' } } }),
      (error: unknown) => error instanceof errors.ResponseError && /result window is too large/i.test(error.message),
    );
    console.log('from + size = 10100 превышает окно 10000');

    let pages = 0;
    let seen = 0;
    for await (const page of catalogPages(client, index, 100)) {
      pages++;
      for (const doc of page) {
        assert.equal(doc.id, String(count - seen));
        seen++;
      }
      if (pages === 1) {
        // Без снимка видео с более ранней датой попало бы в конец выдачи.
        const extra = { ...video(count + 3), publishedAt: '2026-10-31T10:00:00Z' };
        await client.index<VideoDocument>({ index, id: extra.id, document: extra, refresh: true });
      }
    }
    assert.equal(seen, count);
    assert.equal(pages, 101);
    console.log('PIT: %d видео, %d страниц, порядок от %d до 1', seen, pages, count);
  } finally {
    await client.indices.delete({ index });
  }
}

demo()
  .finally(() => client.close())
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
