const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const childProcess = require("node:child_process");
const { imageSource } = require("./imageSource");

const article = "https://www.chron.com/politics/article/example-title-12345678.php";
const cover = "https://s.hdnux.com/photos/01/23/45/67/12345678/3/rawImage.jpg";
const publicAddress = "93.184.216.34";

function metadata(canonical = article, image = cover, twitterImage = image) {
  return `<head>
    <link rel="canonical" href="${canonical}"/>
    <meta property="og:image" content="${image}"/>
    <meta name="twitter:image" content="${twitterImage}"/>
  </head>`;
}

function transport(t, { status = 200, body = metadata(), stalled = false } = {}) {
  for (const protocol of [require("node:http"), require("node:https")]) {
    const request = t.mock.method(protocol, "request", () => { throw new Error("Unexpected network request"); });
    t.after(() => assert.equal(request.mock.callCount(), 0));
  }
  const calls = [];
  t.mock.method(childProcess, "spawn", (binary, args, options) => {
    const child = new EventEmitter();
    child.exitCode = null;
    child.stdout = new PassThrough();
    child.kill = () => { child.killed = true; };
    calls.push({ binary, args, options, child });
    queueMicrotask(() => {
      const location = status === 302 ? "Location: /politics/article/redirect-12345679.php\r\n" : "";
      child.stdout.write(`HTTP/2 ${status} \r\nContent-Type: text/html\r\n${location}\r\n`);
      if (stalled) return;
      child.stdout.end(body, () => {
        child.exitCode = 0;
        child.emit("close", 0);
      });
    });
    return child;
  });
  return calls;
}

function scheduledCover(t, { address = publicAddress, budget = true, timeoutMs = 1000 } = {}) {
  const resolveHostname = t.mock.fn(async () => [{ address, family: 4 }]);
  const takePublisherRequest = t.mock.fn(() => budget);
  const result = imageSource({ url: article }, { publisherOnly: true, takePublisherRequest, resolveHostname, timeoutMs });
  return { result, resolveHostname, takePublisherRequest };
}

test("scheduled Chron metadata uses one pinned HTTP/2 request", async t => {
  const calls = transport(t);
  const { result, resolveHostname, takePublisherRequest } = scheduledCover(t);
  assert.equal(await result, cover);
  assert.equal(resolveHostname.mock.callCount(), 1);
  assert.deepEqual(resolveHostname.mock.calls[0].arguments, ["www.chron.com", { all: true }]);
  assert.equal(takePublisherRequest.mock.callCount(), 1);
  assert.equal(calls.length, 1);
  const { binary, args, options } = calls[0];
  assert.equal(binary, "/usr/bin/curl");
  assert.deepEqual(options.env, {});
  assert.equal(args[0], "-q");
  for (const flag of ["--http2", "--compressed", "--no-location"]) assert.ok(args.includes(flag), flag);
  const value = flag => args[args.indexOf(flag) + 1];
  assert.equal(value("--resolve"), `www.chron.com:443:${publicAddress}`);
  assert.equal(value("--retry"), "0");
  assert.equal(value("--url"), article);
});

test("scheduled Chron skips the HTTP request when the publisher budget is exhausted", async t => {
  const calls = transport(t);
  const { result, takePublisherRequest } = scheduledCover(t, { budget: false });
  assert.equal(await result, "");
  assert.equal(takePublisherRequest.mock.callCount(), 1);
  assert.equal(calls.length, 0);
});

test("scheduled Chron blocks private DNS before connecting", async t => {
  const calls = transport(t);
  const { result, resolveHostname } = scheduledCover(t, { address: "10.0.0.1" });
  assert.equal(await result, "");
  assert.equal(resolveHostname.mock.callCount(), 1);
  assert.equal(calls.length, 0);
});

for (const status of [403, 429, 302]) {
  test(`scheduled Chron declines HTTP ${status} after one attempt`, async t => {
    const calls = transport(t, { status });
    const { result, takePublisherRequest } = scheduledCover(t);
    assert.equal(await result, "");
    assert.equal(takePublisherRequest.mock.callCount(), 1);
    assert.equal(calls.length, 1);
  });
}

for (const [reason, body] of [
  ["a different canonical story", metadata(article.replace("12345678", "12345679"))],
  ["an image from another host", metadata(article, cover.replace("s.hdnux.com", "images.example"))],
  ["conflicting social images", metadata(article, cover, cover.replace("/3/", "/4/"))],
]) {
  test(`scheduled Chron rejects metadata with ${reason}`, async t => {
    const calls = transport(t, { body });
    const { result } = scheduledCover(t);
    assert.equal(await result, "");
    assert.equal(calls.length, 1);
  });
}

test("scheduled Chron terminates a stalled request at the deadline", async t => {
  const calls = transport(t, { stalled: true });
  const { result } = scheduledCover(t, { timeoutMs: 25 });
  assert.equal(await result, "");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].child.stdout.destroyed, true);
  assert.equal(calls[0].child.killed, true);
});
