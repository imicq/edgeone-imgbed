import { getDatabase } from '../../utils/databaseAdapter.js';
import { readIndex, rebuildIndex } from '../../utils/indexManager.js';

const BATCH_LIMIT = 40;

function json(body, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
}

export async function handle(context) {
    const { request, env } = context;
    if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

    const expected = env.BASIC_PASS;
    if (!expected || request.headers.get('x-maint-key') !== expected) {
        return json({ error: 'Forbidden' }, 403);
    }

    const url = new URL(request.url);
    const finish = url.searchParams.get('finish') === '1';
    const cursor = Math.max(0, parseInt(url.searchParams.get('cursor'), 10) || 0);
    const limit = Math.min(100, Math.max(1, parseInt(url.searchParams.get('limit'), 10) || BATCH_LIMIT));

    try {
        const index = await readIndex(context, { count: -1, includeSubdirFiles: true });
        const all = index.files || [];
        const total = all.length;
        const batch = all.slice(cursor, cursor + limit);
        const db = getDatabase(env);
        let cleared = 0;
        let missing = 0;

        for (const item of batch) {
            if (!item?.id) continue;
            const current = await db.getWithMetadata(item.id);
            if (!current?.metadata) {
                missing += 1;
                continue;
            }
            if (!Object.hasOwn(current.metadata, 'UploadIP') && !Object.hasOwn(current.metadata, 'UploadAddress')) {
                continue;
            }
            const metadata = { ...current.metadata };
            delete metadata.UploadIP;
            delete metadata.UploadAddress;
            await db.put(item.id, current.value ?? '', { metadata });
            cleared += 1;
        }

        const next = cursor + batch.length;
        if (finish) {
            const rebuilt = await rebuildIndex(context);
            if (!rebuilt?.success) {
                return json({ ok: false, error: 'Index rebuild failed', rebuilt, cleared, next, total }, 500);
            }
            return json({ ok: true, done: true, total, cleared, next, rebuilt });
        }

        return json({ ok: true, done: false, complete: next >= total, cursor: next, total, cleared, missing });
    } catch (error) {
        return json({ ok: false, error: error?.message || String(error) }, 500);
    }
}
