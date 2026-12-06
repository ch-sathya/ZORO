export async function* eventData(body) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffered = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffered += value;
      let end;
      while ((end = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0,end).trimEnd();
        buffered = buffered.slice(end+1);
        if (line.startsWith('data:')) yield line.slice(5).trimStart();
      }
    }
    if (buffered.startsWith('data:')) yield buffered.slice(5).trim();
  } finally { await reader.cancel().catch(()=>{}); }
}
