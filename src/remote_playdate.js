// WebSocket frames carry an ordered byte stream. A Web Serial read can end anywhere in that stream.
(function (root) {
  'use strict';

  const frameLimit = 4096;
  const windowBytes = 64 * 1024;
  const windowFrames = 128;
  const stagingBytes = 256 * 1024;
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

  // Forwards only Paradise connection packets to the local adapter.
  const textByte = byte => byte >= 32 && byte <= 126;
  const largestPacket = 0x20014;
  const chunkPrefix = 20;
  const heldLimit = 0x1010 + 4096;

  // Replies the peer sends for the local packet. They can precede a chunk when both
  // devices open at the same time.
  const controlLine = /^(?:(?:ACK|NAK)(?: \d+)?|CAN|ENQ \d+)\r?$/;
  const controlLead = 12;

  // `onHeld` keeps holding past the limit and reports it. Use it only for local debugging.
  function createUartGuard({ decrypt, blockedPayload, onHeld }) {
    const lines = { peer: '', local: '' };
    let mode = 'line', packet = null, got = 0, size = 0, lead = '';
    let held = [], heldBytes = 0, waiting = null, decision = null, release = [], prefix = [];

    function blocked(reason) {
      return Object.assign(new Error('blocked'), { reason });
    }
    function hold(bytes, reason) {
      if (!bytes.length) return;
      heldBytes += bytes.length;
      if (heldBytes > heldLimit) {
        if (!onHeld) throw blocked('held');
        onHeld(heldBytes);
      }
      held.push(bytes.slice());
      waiting = reason;
    }
    function startChunk() {
      mode = 'chunk';
      got = 0;
      lead = '';
      size = 16 + Math.min(0x1000, packet.length - packet.index * 0x1000);
    }
    function peerLine(line) {
      const words = line.trim().split(/\s+/);
      if (words[0] !== 'PKT') return;
      if (words.length !== 2 || !/^\d{1,7}$/.test(words[1]) || +words[1] > largestPacket) throw blocked('length');
      packet = { length: +words[1], index: 0 };
      mode = packet.length ? 'begin' : 'line';
    }
    // Returns the prefix that can be written now. The rest waits in `held`.
    function scan(bytes, out) {
      for (let offset = 0; offset < bytes.length;) {
        if (waiting) {
          hold(bytes.subarray(offset), waiting);
          return;
        }
        if (mode === 'chunk' && !got && lead !== null) {
          const byte = bytes[offset];
          if (byte === 10 && controlLine.test(lead)) {
            out.push(Uint8Array.from(lead + '\n', character => character.charCodeAt(0)));
            lead = '';
            offset++;
            continue;
          }
          if (byte !== 10 && (textByte(byte) || byte === 13) && lead.length < controlLead) {
            lead += String.fromCharCode(byte);
            offset++;
            continue;
          }
          // The bytes start the chunk. Count them as chunk data.
          const replay = Uint8Array.from(lead, character => character.charCodeAt(0));
          lead = null;
          const rest = new Uint8Array(replay.length + bytes.length - offset);
          rest.set(replay);
          rest.set(bytes.subarray(offset), replay.length);
          scan(rest, out);
          return;
        }
        if (mode === 'chunk') {
          // A loader header needs at least four payload bytes.
          if (packet.index === 0 && size >= chunkPrefix && got < chunkPrefix) {
            const count = Math.min(chunkPrefix - got, bytes.length - offset);
            prefix.push(bytes.slice(offset, offset + count));
            got += count;
            offset += count;
            if (got === chunkPrefix) {
              waiting = 'decode';
              decision = inspect();
            }
            continue;
          }
          const count = Math.min(size - got, bytes.length - offset);
          out.push(bytes.subarray(offset, offset + count));
          got += count;
          offset += count;
          if (got === size) mode = 'reply';
          continue;
        }
        const byte = bytes[offset];
        if (byte === 10) {
          peerLine(lines.peer ?? '');
          lines.peer = '';
        } else if (byte !== 13 && byte !== 0) {
          if (!textByte(byte) && (mode === 'begin' || mode === 'reply')) {
            hold(bytes.subarray(offset), 'reply');
            return;
          }
          lines.peer = textByte(byte) && lines.peer !== null && lines.peer.length < 24 ? lines.peer + String.fromCharCode(byte) : null;
        }
        out.push(bytes.subarray(offset, offset + 1));
        offset++;
      }
    }
    async function inspect() {
      const header = new Uint8Array(chunkPrefix);
      let offset = 0;
      for (const part of prefix) { header.set(part, offset); offset += part.length; }
      const plain = await decrypt(header.subarray(0, 4), header.subarray(4));
      const tcp = plain[4] === 0x54 && plain[5] === 0x43 && plain[6] === 0x50;
      if (tcp && plain[8] === 0 && blockedPayload.every((value, index) => plain[12 + index] === value)) throw blocked('loader');
    }
    function resume(out) {
      const pending = held;
      held = [];
      heldBytes = 0;
      waiting = null;
      for (const part of pending) scan(part, out);
    }
    function localLine(line) {
      const words = line.trim().split(/\s+/);
      if (!packet || (mode !== 'begin' && mode !== 'reply')) return;
      if (words[0] === 'CAN') {
        packet = null;
        mode = 'line';
      } else if (words[0] === 'ACK' && mode === 'begin') startChunk();
      else if (words[0] === 'ACK') {
        packet.index++;
        if (packet.index * 0x1000 >= packet.length) {
          packet = null;
          mode = 'line';
        } else startChunk();
      } else if (words[0] === 'NAK') startChunk();
      else if (words[0] === 'ENQ' && /^\d+$/.test(words[1] ?? '') && +words[1] <= packet.index) {
        packet.index = +words[1];
        startChunk();
      } else return;
      if (waiting === 'reply') resume(release);
    }
    return {
      local(bytes) {
        for (const byte of bytes) {
          if (byte === 10) {
            // The local device can reply right after the last byte of its own chunk.
            const reply = /(?:(?:ACK|NAK)(?: \d+)?|CAN|ENQ \d+)$/.exec(lines.local);
            if (reply) localLine(reply[0]);
            lines.local = '';
          } else if (byte !== 13 && byte !== 0) {
            lines.local = textByte(byte) ? (lines.local + String.fromCharCode(byte)).slice(-24) : '';
          }
        }
      },
      async peer(bytes) {
        const out = release;
        release = [];
        scan(bytes, out);
        while (decision) {
          const pending = decision;
          decision = null;
          await pending;
          out.push(...prefix);
          prefix = [];
          resume(out);
        }
        const length = out.reduce((total, part) => total + part.length, 0);
        const result = new Uint8Array(length);
        let offset = 0;
        for (const part of out) { result.set(part, offset); offset += part.length; }
        return result;
      },
      get pending() { return release.length > 0 || !!decision; },
    };
  }

  function inviteFromPage(location, history) {
    const fragment = location.hash;
    if (!fragment.startsWith('#playdate=')) return null;
    history.replaceState(history.state, '', location.pathname + location.search + '#remote-connection');
    const query = new URLSearchParams(fragment.slice(1));
    const token = query.get('playdate');
    const pairingCode = /^[3479ACDEFHJKMNPQRTUVWXY]{4}-[3479ACDEFHJKMNPQRTUVWXY]{4}$/;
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

  // With `onWatchdog`, flow-control limits report a warning and the bridge stays open.
  function bridge(socket, serial, onFailure, delay = batchDelay, trace, codec, guard, onWatchdog) {
    const encoded = codec === codecName;
    const batch = new Uint8Array(frameLimit - Number(encoded));
    const queue = [], outgoing = [];
    let size = 0, timer, lastRead = -Infinity, queuedBytes = 0, writing = false, active = true;
    let sending = false, outgoingBytes = 0, creditTimer, creditUart = 0, creditFrames = 0;
    let inflightBytes = 0, inflightUart = 0, inflightFrames = 0;
    const document = root.document;
    const stats = { sentFrames: 0, sentBytes: 0, receivedFrames: 0, receivedBytes: 0,
      sentWireBytes: 0, receivedWireBytes: 0, drainMessages: 0, peakInFlightUart: 0, peakQueuedUart: 0 };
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
    // Returns true when the bridge closes.
    function limit(reason, detail) {
      if (!onWatchdog) {
        fail('buffer');
        return true;
      }
      onWatchdog(reason, detail);
      return false;
    }
    function sendFrame(frame, original) {
      if (socket.readyState !== 1) return fail('lost');
      if (socket.bufferedAmount + frame.length > windowBytes + 4096 &&
          limit('send buffer', socket.bufferedAmount + ' B buffered')) return;
      try { socket.send(frame); } catch { return fail('lost'); }
      inflightBytes += frame.length;
      inflightUart += original;
      inflightFrames++;
      stats.peakInFlightUart = Math.max(stats.peakInFlightUart, inflightUart);
      if (trace) trace.add('WS TX', undefined, '@' + stats.sentBytes + ' ' + original + ' B' +
        (encoded ? ' · ' + frame.length + ' B over relay' : ''));
      stats.sentBytes += original;
      stats.sentWireBytes += frame.length;
      stats.sentFrames++;
    }
    async function sendQueue() {
      if (sending) return;
      sending = true;
      try {
        while (active && outgoing.length) {
          const entry = outgoing[0];
          const { bytes } = entry;
          if (inflightUart + bytes.length > windowBytes || inflightFrames >= windowFrames) return;
          entry.frame ??= encoded ? await encodeFrame(bytes) : bytes;
          if (!active || inflightBytes + entry.frame.length > windowBytes) return;
          outgoing.shift();
          outgoingBytes -= bytes.length + Number(encoded);
          sendFrame(entry.frame, bytes.length);
        }
      } catch { fail('lost'); }
      finally { sending = false; }
    }
    function credit({ bytes, uartBytes, frames }) {
      if (!active) return;
      if (!Number.isInteger(bytes) || !Number.isInteger(uartBytes) || !Number.isInteger(frames) ||
          frames < 1 || bytes < frames || uartBytes < frames) return fail('buffer');
      if ((bytes > inflightBytes || uartBytes > inflightUart || frames > inflightFrames) &&
          limit('credit', frames + ' frames for ' + inflightFrames + ' in flight')) return;
      inflightBytes = Math.max(0, inflightBytes - bytes);
      inflightUart = Math.max(0, inflightUart - uartBytes);
      inflightFrames = Math.max(0, inflightFrames - frames);
      void sendQueue();
    }
    function flush() {
      clearTimeout(timer);
      timer = undefined;
      if (!active || !size) return;
      if (socket.readyState !== 1) return fail('lost');
      if (outgoingBytes + size + Number(encoded) > stagingBytes || outgoing.length >= windowFrames) {
        trace?.add('WS TX BUFFER FULL', undefined, outgoingBytes + ' B queued, ' + size + ' B pending');
        if (limit('staging', outgoingBytes + ' B queued')) return;
      }
      outgoing.push({ bytes: batch.slice(0, size) });
      outgoingBytes += size + Number(encoded);
      size = 0;
      void sendQueue();
    }
    function feed(bytes) {
      if (!active) return;
      trace?.add('UART READ', bytes);
      if (guard) {
        guard.local(bytes);
        if (guard.pending && !writing) void writeQueue();
      }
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
      try { socket.send(JSON.stringify({ type: 'drained', frames: creditFrames })); }
      catch { return fail('lost'); }
      stats.drainMessages++;
      creditUart = creditFrames = 0;
    }
    async function guarded(bytes) {
      if (!guard) return bytes;
      try { return await guard.peer(bytes); }
      catch (error) {
        if (active) trace?.add('UART BLOCKED', undefined, error?.reason || '');
        fail(error?.message === 'blocked' ? 'blocked' : 'lost');
        return null;
      }
    }
    async function writeQueue() {
      writing = true;
      try {
        while (active && (queue.length || guard?.pending)) {
          if (!queue.length) {
            // Bytes released after the local device answered.
            const bytes = await guarded(new Uint8Array(0));
            if (!bytes || !active) return;
            if (bytes.length) {
              try { await serial.write(bytes); }
              catch { if (active) fail('adapter'); return; }
            }
            continue;
          }
          const { frame, length } = queue[0];
          let received;
          try { received = !encoded ? frame : frame[0] === 0 ? frame.subarray(1) : await decodeFrame(frame, length); }
          catch {
            if (active) trace?.add('WS CODEC ERROR');
            return fail('lost');
          }
          if (!active) return;
          trace?.add('WS RX', received);
          const bytes = await guarded(received);
          if (!bytes || !active) return;
          const started = trace ? performance.now() : 0;
          try { if (bytes.length) await serial.write(bytes); }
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
          stats.receivedBytes += received.length;
          stats.receivedWireBytes += frame.length;
          stats.receivedFrames++;
          creditUart += received.length;
          creditFrames++;
          if (creditFrames >= 8 || creditUart >= 8192 || (!queue.length && document?.hidden)) acknowledge();
          else if (creditTimer === undefined) creditTimer = setTimeout(acknowledge, creditDelay);
        }
      } finally { writing = false; }
    }
    function receive(data) {
      if (!active) return;
      const frame = new Uint8Array(data);
      const length = !encoded ? frame.length : frameSize(frame);
      if (!length || frame.length > frameLimit) {
        trace?.add('WS RX REJECTED', undefined, frame.length + ' B malformed frame');
        fail('buffer');
        return;
      }
      if (queuedBytes + length > windowBytes || queue.length >= windowFrames) {
        const detail = frame.length + ' B incoming, ' + queuedBytes + ' B in ' + queue.length + ' queued frames';
        trace?.add(onWatchdog ? 'WS RX OVER WINDOW' : 'WS RX REJECTED', undefined, detail);
        if (limit('receive window', detail)) return;
      }
      queue.push({ frame, length });
      queuedBytes += length;
      stats.peakQueuedUart = Math.max(stats.peakQueuedUart, queuedBytes);
      if (!writing) void writeQueue();
    }
    function stop() {
      active = false;
      document?.removeEventListener('visibilitychange', visibilityChanged);
      clearTimeout(timer);
      clearTimeout(creditTimer);
      size = queuedBytes = outgoingBytes = creditUart = creditFrames = 0;
      queue.length = outgoing.length = 0;
    }
    return { feed, receive, credit, stop, stats };
  }

  const api = { bridge, batchDelay, createTrace, createUartGuard, supportedCodec };
  if (typeof module !== 'undefined') module.exports = api;
  else root.ParaLabPlaydate = { ...api, inviteFromPage, invite: inviteFromPage(root.location, root.history) };
})(globalThis);
