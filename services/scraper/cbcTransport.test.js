const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const http2 = require("node:http2");
const { fetchImageWidth } = require("./imageSource");

const url = "https://i.cbc.ca/ais/example/full/max/0/default.jpg?im=Crop%3B";
const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];
// JPEG header for a 1280 x 720 image.
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 2, 208, 5, 0, 3, 1, 17, 0, 2, 17, 0, 3, 17, 0]);

function transport(t, { status = 206, bytes = jpeg, stalled = false } = {}) {
  const calls = [];
  // Block accidental HTTP/1 requests before they reach a socket.
  for (const mod of [require("node:http"), require("node:https")]) {
    t.mock.method(mod, "request", () => { throw new Error("Unexpected network request"); });
  }
  t.mock.method(http2, "connect", (origin, options, callback) => {
    const client = new EventEmitter();
    client.destroyed = false;
    client.destroy = () => { client.destroyed = true; };
    client.close = () => client.destroy();
    client.request = (headers) => {
      const stream = new PassThrough();
      const call = { origin, options, headers, client, stream };
      calls.push(call);
      stream.end = () => {
        queueMicrotask(() => {
          stream.emit("response", { ":status": status, "content-type": "image/jpeg", location: "/other" });
          if (bytes) stream.write(bytes);
          if (!stalled) stream.push(null);
        });
        return stream;
      };
      return stream;
    };
    queueMicrotask(() => { callback?.(); client.emit("connect"); });
    return client;
  });
  return calls;
}

test("CBC width finishes from a complete JPEG header while the body stalls", async t => {
  const calls = transport(t, { stalled: true });
  assert.equal(await fetchImageWidth(url, { resolveHostname: publicDns, imageTimeoutMs: 100 }), 1280);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers[":method"], "GET");
  assert.equal(calls[0].headers.range, "bytes=0-65535");
  assert.equal(calls[0].headers[":path"], "/ais/example/full/max/0/default.jpg?im=Crop%3B");
  assert.equal(typeof calls[0].options.lookup, "function");
  assert.equal(calls[0].stream.destroyed, true);
  assert.equal(calls[0].client.destroyed, true);
});

test("CBC deadline destroys a stalled stream and session", async t => {
  const calls = transport(t, { bytes: null, stalled: true });
  const errors = [];
  assert.equal(await fetchImageWidth(url, {
    resolveHostname: publicDns, imageTimeoutMs: 20, onImageFailure: failure => errors.push(failure.reason),
  }), null);
  assert.deepEqual(errors, ["request_timeout"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].stream.destroyed, true);
  assert.equal(calls[0].client.destroyed, true);
});

test("CBC ignores bytes beyond the requested range", async t => {
  const calls = transport(t, { bytes: Buffer.concat([Buffer.alloc(65536), jpeg]), stalled: true });
  assert.equal(await fetchImageWidth(url, { resolveHostname: publicDns, imageTimeoutMs: 100 }), null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].stream.destroyed, true);
  assert.equal(calls[0].client.destroyed, true);
});

for (const status of [403, 429, 302]) {
  test(`CBC ${status} stops without retry or redirect`, async t => {
    const calls = transport(t, { status });
    const errors = [];
    assert.equal(await fetchImageWidth(url, {
      resolveHostname: publicDns, imageTimeoutMs: 100, onImageFailure: failure => errors.push(failure),
    }), null);
    assert.deepEqual(errors, [{ reason: "http_status", status }]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].stream.destroyed, true);
    assert.equal(calls[0].client.destroyed, true);
  });
}

test("CBC private DNS is blocked before connecting", async t => {
  const calls = transport(t);
  const connect = http2.connect;
  assert.equal(await fetchImageWidth(url, {
    resolveHostname: async () => [{ address: "10.0.0.1", family: 4 }], imageTimeoutMs: 100,
  }), null);
  assert.equal(connect.mock.callCount(), 0);
  assert.equal(calls.length, 0);
});
