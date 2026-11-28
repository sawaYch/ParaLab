// WebSocket frames carry an ordered byte stream. A Web Serial read can end anywhere in that stream.
(function (root) {
  'use strict';

  const frameLimit = 4096;
  const windowBytes = 64 * 1024;
  const windowFrames = 512;
  const batchDelay = 2;
  const bulkDelay = 4;
  const creditDelay = 4;
  const codecName = 'deflate-raw-v1';

  function supportedCodec() {
    try {
      new root.CompressionStream('deflate-raw');
      new root.DecompressionStream('deflate-raw');
      return codecName;
    } catch { return undefined; }
  }

  async function encodeFrame(bytes) {
    if (bytes.length >= 128) {
      try {
        const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
        const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
        if (compressed.length + 3 < bytes.length + 1) {
          const frame = new Uint8Array(compressed.length + 3);
          frame.set([1, bytes.length & 255, bytes.length >>> 8]);
          frame.set(compressed, 3);
          return frame;
        }
      } catch { /* Raw framing remains available when compression fails. */ }
    }
    const frame = new Uint8Array(bytes.length + 1);
    frame.set(bytes, 1);
    return frame;
  }

  function frameSize(frame) {
    if (frame[0] === 0 && frame.length > 1) return frame.length - 1;
    if (frame[0] === 1 && frame.length > 3) {
      const size = frame[1] | frame[2] << 8;
      if (size > 0 && size < frameLimit) return size;
    }
    return 0;
  }

  async function decodeFrame(frame, length) {
    const bytes = new Uint8Array(length);
    const stream = new Blob([frame.subarray(3)]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const reader = stream.getReader();
    let offset = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (offset + value.length > length) throw Error('Inflated UART frame exceeds its advertised size');
        bytes.set(value, offset);
        offset += value.length;
      }
      if (offset !== length) throw Error('Inflated UART frame length does not match');
      return bytes;
    } finally {
      await reader.cancel().catch(() => {});
    }
  }

  function inviteFromPage(location, history) {
    const fragment = location.hash;
    if (!fragment.startsWith('#playdate=')) return null;
    history.replaceState(history.state, '', location.pathname + location.search + '#remote-connection');
    const query = new URLSearchParams(fragment.slice(1));
    const token = query.get('playdate');
    const pairingCode = /^(?:[3479ACDEFHJKMNPQRTUVWXY]{4}-[3479ACDEFHJKMNPQRTUVWXY]{4}|[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5})$/;
    if (pairingCode.test(token)) return { code: token };
    const room = /^v1\.([0-9a-f]{32})\.guest\.\d{13}\.[\w-]{43}$/.exec(token)?.[1];
    const code = query.get('code');
    return room ? { room, token, code: pairingCode.test(code) ? code : '' } : {};
  }

  function createTrace(observe, record = true) {
    if (!record) return {
      add(label, bytes) {
        if (bytes && label === 'UART READ') observe?.(0, bytes.slice());
        if (bytes && label === 'WS RX') observe?.(1, bytes.slice());
      },
    };
    const maxEntries = 16384;
    const maxBytes = 1024 * 1024;
    const entries = new Array(maxEntries);
    const offsets = new Map();
    const start = performance.now();
    const date = new Date().toISOString();
    let first = 0, count = 0, retainedBytes = 0, dropped = 0, revision = 0;

    function add(label, bytes, detail = '') {
      const length = bytes?.byteLength ?? 0;
      const offset = offsets.get(label) ?? 0;
      if (length) offsets.set(label, offset + length);
      while (count && (count === maxEntries || retainedBytes + length > maxBytes)) {
        retainedBytes -= entries[first].bytes?.byteLength ?? 0;
        entries[first] = undefined;
        first = (first + 1) % maxEntries;
        count--;
        dropped++;
      }
      if (length > maxBytes) {
        dropped++;
      } else {
        const copy = bytes?.slice();
        entries[(first + count) % maxEntries] = { elapsed: performance.now() - start, label, bytes: copy, offset, detail };
        retainedBytes += length;
        count++;
        if (copy && label === 'UART READ') observe?.(0, copy);
        if (copy && label === 'WS RX') observe?.(1, copy);
      }
      revision++;
    }

    function format(limit = maxEntries, previewBytes = maxBytes) {
      const lines = ['UART 460800 8-N-1 | UTC ' + date + ' | elapsed ms | offsets in decimal'];
      if (dropped) lines.push(dropped + ' earlier events discarded (log capacity).');
      if (count > limit) lines.push('Showing the latest ' + limit + ' of ' + count + ' retained events.');
      const hex = Array.from({ length: 256 }, (_, value) => value.toString(16).padStart(2, '0'));
      for (let index = Math.max(0, count - limit); index < count; index++) {
        const { elapsed, label, bytes, offset, detail } = entries[(first + index) % maxEntries];
        let line = '+' + elapsed.toFixed(1).padStart(9) + ' ms  ' + label;
        if (detail) line += '  ' + detail;
        if (bytes?.length) {
          const shown = bytes.subarray(0, previewBytes);
          const values = [];
          let ascii = '';
          for (const value of shown) {
            values.push(hex[value]);
            ascii += value === 10 ? '\\n' : value === 13 ? '\\r' : value >= 32 && value <= 126 ? String.fromCharCode(value) : '.';
          }
          line += '  @' + offset + ' ' + bytes.length + ' B  ' + values.join(' ') + '  |' + ascii + '|';
          if (shown.length < bytes.length) line += ' …';
        }
        lines.push(line);
      }
      return lines.join('\n') + '\n';
    }

    return { add, format, get revision() { return revision; } };
  }

  function bridge(socket, serial, onFailure, delay = batchDelay, trace, codec) {
    const encoded = codec === codecName;
    const batch = new Uint8Array(frameLimit - Number(encoded));
    const queue = [], outgoing = [];
    let size = 0, timer, lastRead = -Infinity, queuedBytes = 0, writing = false, active = true;
    let sending = false, outgoingBytes = 0, creditTimer, creditBytes = 0, creditFrames = 0;
    const document = root.document;
    const stats = { sentFrames: 0, sentBytes: 0, receivedFrames: 0, receivedBytes: 0,
      sentWireBytes: 0, receivedWireBytes: 0, drainMessages: 0 };
    function visibilityChanged() {
      trace?.add(document.hidden ? 'TAB HIDDEN' : 'TAB VISIBLE');
      if (document.hidden) {
        flush();
        acknowledge();
      }
    }
    document?.addEventListener('visibilitychange', visibilityChanged);
    function fail(reason) {
      if (!active) return;
      trace?.add('BRIDGE ERROR', undefined, reason);
      stop();
      onFailure(reason);
    }
    function sendFrame(frame, original) {
      if (socket.readyState !== 1) return fail('lost');
      if (socket.bufferedAmount + frame.length > windowBytes) return fail('buffer');
      try { socket.send(frame); } catch { return fail('lost'); }
      if (trace) trace.add('WS TX', undefined, '@' + stats.sentBytes + ' ' + original + ' B' +
        (encoded ? ' · ' + frame.length + ' B over relay' : ''));
      stats.sentBytes += original;
      stats.sentWireBytes += frame.length;
      stats.sentFrames++;
    }
    async function sendQueue() {
      sending = true;
      try {
        while (active && outgoing.length) {
          const bytes = outgoing[0];
          const frame = await encodeFrame(bytes);
          if (!active) return;
          outgoing.shift();
          outgoingBytes -= bytes.length + 1;
          sendFrame(frame, bytes.length);
        }
      } catch { fail('lost'); }
      finally { sending = false; }
    }
    function flush() {
      clearTimeout(timer);
      timer = undefined;
      if (!active || !size) return;
      if (socket.readyState !== 1) return fail('lost');
      if (socket.bufferedAmount + outgoingBytes + size + Number(encoded) > windowBytes ||
          outgoing.length >= windowFrames) {
        trace?.add('WS TX BUFFER FULL', undefined, socket.bufferedAmount + outgoingBytes + ' B queued, ' + size + ' B pending');
        return fail('buffer');
      }
      const bytes = batch.slice(0, size);
      size = 0;
      if (!encoded) return sendFrame(bytes, bytes.length);
      outgoing.push(bytes);
      outgoingBytes += bytes.length + 1;
      if (!sending) void sendQueue();
    }
    function feed(bytes) {
      if (!active) return;
      trace?.add('UART READ', bytes);
      const now = performance.now();
      const wait = delay === batchDelay && bytes.length >= 32 && now - lastRead <= bulkDelay * 2 ? bulkDelay : delay;
      lastRead = now;
      for (let offset = 0; active && offset < bytes.length;) {
        const length = Math.min(batch.length - size, bytes.length - offset);
        batch.set(bytes.subarray(offset, offset + length), size);
        size += length;
        offset += length;
        if (!wait || document?.hidden || size >= 1024) flush();
      }
      if (active && size && timer === undefined) timer = setTimeout(flush, wait);
    }
    function acknowledge() {
      clearTimeout(creditTimer);
      creditTimer = undefined;
      if (!active || !creditFrames) return;
      if (socket.readyState !== 1) return fail('lost');
      try { socket.send(JSON.stringify({ type: 'drained', bytes: creditBytes, frames: creditFrames })); }
      catch { return fail('lost'); }
      stats.drainMessages++;
      creditBytes = creditFrames = 0;
    }
    async function writeQueue() {
      writing = true;
      try {
        while (active && queue.length) {
          const { frame, length } = queue[0];
          let bytes;
          try { bytes = !encoded ? frame : frame[0] === 0 ? frame.subarray(1) : await decodeFrame(frame, length); }
          catch {
            if (active) trace?.add('WS CODEC ERROR');
            return fail('lost');
          }
          if (!active) return;
          trace?.add('WS RX', bytes);
          const started = trace ? performance.now() : 0;
          try { await serial.write(bytes); }
          catch (error) {
            if (active) {
              trace?.add('UART WRITE ERROR', undefined, '@' + stats.receivedBytes + ' ' + bytes.length + ' B ' + (error?.name || ''));
              fail('adapter');
            }
            return;
          }
          if (!active) return;
          if (trace) trace.add('UART WRITE OK', undefined, '@' + stats.receivedBytes + ' ' + bytes.length + ' B in ' + (performance.now() - started).toFixed(1) + ' ms');
          queue.shift();
          queuedBytes -= length;
          stats.receivedBytes += bytes.length;
          stats.receivedWireBytes += frame.length;
          stats.receivedFrames++;
          creditBytes += frame.length;
          creditFrames++;
          if (creditFrames >= 8 || creditBytes >= 8192 || (!queue.length && document?.hidden)) acknowledge();
          else if (creditTimer === undefined) creditTimer = setTimeout(acknowledge, creditDelay);
        }
      } finally { writing = false; }
    }
    function receive(data) {
      if (!active) return;
      const frame = new Uint8Array(data);
      const length = !encoded ? frame.length : frameSize(frame);
      if (!length || frame.length > frameLimit || queuedBytes + length > windowBytes || queue.length >= windowFrames) {
        trace?.add('WS RX REJECTED', undefined, frame.length + ' B incoming, ' + queuedBytes + ' B in ' + queue.length + ' queued frames');
        fail('buffer');
        return;
      }
      queue.push({ frame, length });
      queuedBytes += length;
      if (!writing) void writeQueue();
    }
    function stop() {
      active = false;
      document?.removeEventListener('visibilitychange', visibilityChanged);
      clearTimeout(timer);
      clearTimeout(creditTimer);
      size = queuedBytes = outgoingBytes = creditBytes = creditFrames = 0;
      queue.length = outgoing.length = 0;
    }
    return { feed, receive, stop, stats };
  }

  const api = { bridge, batchDelay, createTrace, supportedCodec };
  if (typeof module !== 'undefined') module.exports = api;
  else root.ParaLabPlaydate = { ...api, inviteFromPage, invite: inviteFromPage(root.location, root.history) };
})(globalThis);
