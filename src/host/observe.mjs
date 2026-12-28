import { codes, TaskStationError } from '../shared/errors.mjs';

/** Must be registered as a Connection exact Fetch route: the framework enforces owner before entry. */
export function createObserveHandler(service, schemas) {
  const encoder = new TextEncoder();
  return request => {
    if (request.method !== 'GET' || new URL(request.url).search) return new Response('Invalid observation request', { status: 400 });
    let iterator;
    try { iterator = service.observe({ signal: request.signal }); }
    catch (error) { return Response.json({ code: error instanceof TaskStationError ? error.code : codes.unavailable }, { status: 503 }); }
    let stopped = false;
    const stop = async () => { if (!stopped) { stopped = true; await iterator.return(); } };
    const body = new ReadableStream({
      async pull(controller) {
        try {
          const item = await iterator.next();
          if (stopped) return;
          if (item.done) { await stop(); controller.close(); return; }
          controller.enqueue(encoder.encode(JSON.stringify({ type: 'snapshot', snapshot: item.value, limits: schemas.limits }) + '\n'));
        } catch (error) {
          if (stopped) return;
          controller.enqueue(encoder.encode(JSON.stringify({ type: 'error', code: error instanceof TaskStationError ? error.code : codes.unavailable,
            message: 'Task observation stopped; recover storage before reconnecting' }) + '\n'));
          await stop(); controller.close();
        }
      },
      cancel: stop,
    }, { highWaterMark: 0 });
    return new Response(body, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' } });
  };
}
