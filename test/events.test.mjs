import test from 'node:test';
import assert from 'node:assert/strict';
import { eventData } from '../events.mjs';

test('event stream handles fragmented UTF-8, CRLF and a final unterminated line', async () => {
  const bytes = Buffer.from(': keepalive\r\ndata: {"delta":"café"}\r\n\r\ndata: [DONE]');
  const input = new ReadableStream({
    start(controller) {
      for (let i=0; i<bytes.length; i+=2) controller.enqueue(bytes.subarray(i,i+2));
      controller.close();
    },
  });
  assert.deepEqual(await Array.fromAsync(eventData(input)), ['{"delta":"café"}','[DONE]']);
});
