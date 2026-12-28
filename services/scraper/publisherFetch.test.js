const assert = require("node:assert/strict");
const { EventEmitter, once } = require("node:events");
const http = require("node:http");
const https = require("node:https");
const { PassThrough, Readable } = require("node:stream");
const test = require("node:test");
const { brotliCompressSync, deflateSync, gzipSync } = require("node:zlib");
const publisherFetch = require("./publisherFetch");

const article = "https://publisher.example/story";
const manual = { redirect: "manual", agent: url => (url.protocol === "https:" ? https : http).globalAgent };

function mockRequest(t, protocol, receive) {
  const requests = [];
  t.mock.method(protocol, "request", (url, options, callback) => {
    const request = new EventEmitter();
    request.end = () => {
      requests.push({ url, options });
      queueMicrotask(() => receive(request, callback));
    };
    return request;
  });
  return requests;
}

test("publisher transport uses the selected agent and returns a manual HEAD redirect", async t => {
  const agent = new https.Agent();
  t.after(() => agent.destroy());
  const { signal } = new AbortController();
  const location = "https://publisher.example/destination";
  const raw = Object.assign(Readable.from([]), {
    statusCode: 301, headers: { location, "content-encoding": "gzip" },
  });
  const requests = mockRequest(t, https, (_request, respond) => respond(raw));
  const response = await publisherFetch(article, {
    agent: url => {
      assert.equal(url.href, article);
      return agent;
    },
    signal, method: "HEAD", redirect: "manual", headers: { Accept: "text/html" },
  });
  assert.equal(response.status, 301);
  assert.equal(response.ok, false);
  assert.equal(response.headers.get("Location"), location);
  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.equal(request.url.href, article);
  assert.equal(request.options.agent, agent);
  assert.equal(request.options.signal, signal);
  assert.equal(request.options.method, "HEAD");
  assert.equal(new Headers(request.options.headers).get("accept"), "text/html");
});

test("publisher transport rejects embedded URL credentials before opening a request", async t => {
  const request = t.mock.method(https, "request", () => assert.fail("Unexpected request"));
  await assert.rejects(async () => publisherFetch("https://fixture:sample@publisher.example/story", {
    agent: () => assert.fail("Unexpected agent selection"),
    redirect: "manual",
  }));
  assert.equal(request.mock.callCount(), 0);
});

test("publisher transport exposes gzip, Brotli and deflate as decoded Node streams", async t => {
  const payload = Buffer.from("<html><title>Publisher story</title></html>");
  for (const [encoding, compress] of [["gzip", gzipSync], ["br", brotliCompressSync], ["deflate", deflateSync]]) {
    await t.test(encoding, async t => {
      const compressed = compress(payload);
      const raw = Object.assign(Readable.from([compressed.subarray(0, 4), compressed.subarray(4)]), {
        statusCode: 200, headers: { "content-encoding": encoding },
      });
      const requests = mockRequest(t, http, (_request, respond) => respond(raw));
      const response = await publisherFetch("http://publisher.example/story", manual);
      assert.equal(response.ok, true);
      const chunks = [];
      for await (const chunk of response.body) chunks.push(chunk);
      assert.deepEqual(Buffer.concat(chunks), payload);
      assert.equal(requests.length, 1);
    });
  }
});

test("destroying a decoded publisher body also closes the raw stream", async t => {
  const raw = Object.assign(new PassThrough(), { statusCode: 200, headers: { "content-encoding": "gzip" } });
  mockRequest(t, https, (_request, respond) => respond(raw));
  const response = await publisherFetch(article, manual);
  const closed = once(raw, "close").catch(error => {
    assert.equal(error.code, "ERR_STREAM_PREMATURE_CLOSE");
  });
  response.body.destroy();
  await closed;
  assert.equal(raw.destroyed, true);
});

test("publisher transport rejects a request error without retrying", async t => {
  const failure = new Error("Fixture request failed");
  const requests = mockRequest(t, https, request => request.emit("error", failure));
  await assert.rejects(publisherFetch(article, manual), error => error === failure);
  assert.equal(requests.length, 1);
});
