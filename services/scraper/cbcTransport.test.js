const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const http = require("node:http");
const https = require("node:https");
const { PassThrough } = require("node:stream");
const childProcess = require("node:child_process");
const { fetchImageWidth } = require("./imageSource");

const url = "https://i.cbc.ca/ais/example/full/max/0/default.jpg?im=Crop%3B";
const sbsImage = "https://img.sbs.co.kr/newimg/news/20261229/123456789_1280.jpg";
const pinnedImages = [["CBC", url], ["SBS", sbsImage]];
const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];
// JPEG header for a 1280 x 720 image.
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 2, 208, 5, 0, 3, 1, 17, 0, 2, 17, 0, 3, 17, 0]);

function transport(t, { status = 206, bytes = jpeg, stalled = false, exitCode } = {}) {
  const calls = [];
  for (const mod of [http, https]) {
    t.mock.method(mod, "request", () => { throw new Error("Unexpected network request"); });
  }
  t.mock.method(childProcess, "spawn", (binary, args, options) => {
    const child = new EventEmitter();
    child.exitCode = null;
    child.stdout = new PassThrough();
    child.kill = () => { child.killed = true; };
    calls.push({ binary, args, options, child });
    queueMicrotask(() => {
      if (exitCode) {
        child.exitCode = exitCode;
        return child.emit("close", exitCode);
      }
      child.stdout.write(`HTTP/2 ${status} \r\nContent-Type: image/jpeg\r\n`);
      if (status === 302) child.stdout.write("Location: https://unexpected.example/another.jpg\r\n");
      child.stdout.write("\r\n");
      if (bytes) child.stdout.write(bytes);
      if (!stalled) child.stdout.end();
    });
    return child;
  });
  return calls;
}

function assertPinnedRequest(calls, image) {
  assert.equal(calls.length, 1);
  const { binary, args, options, child } = calls[0];
  assert.equal(binary, "/usr/bin/curl");
  assert.deepEqual(options.env, {});
  assert.equal(options.shell, undefined);
  assert.equal(args[0], "-q");
  for (const option of ["--http2", "--no-location", "--globoff", "--no-buffer"]) assert.ok(args.includes(option));
  const value = flag => args[args.indexOf(flag) + 1];
  assert.equal(value("--resolve"), `${new URL(image).hostname}:443:93.184.216.34`);
  assert.equal(value("--noproxy"), "*");
  assert.equal(value("--proto"), "=https");
  assert.equal(value("--range"), "0-65535");
  assert.equal(value("--retry"), "0");
  assert.equal(value("--max-time"), "1.5");
  assert.equal(value("--url"), image);
  assert.equal(http.request.mock.callCount(), 0);
  assert.equal(https.request.mock.callCount(), 0);
  assert.equal(child.stdout.destroyed, true);
  assert.equal(child.killed, true);
}

for (const [publisher, image] of pinnedImages) {
  test(`${publisher} width finishes from a complete JPEG header while the body stalls`, async t => {
    const calls = transport(t, { stalled: true });
    const hosts = [];
    assert.equal(await fetchImageWidth(image, {
      publisherOnly: true,
      async resolveHostname(hostname) {
        hosts.push(hostname);
        return publicDns();
      },
    }), 1280);
    assert.deepEqual(hosts, [new URL(image).hostname]);
    assertPinnedRequest(calls, image);
  });
}

for (const exitCode of [35, 56, 60]) {
  test(`CBC curl error ${exitCode} stops after one attempt and distinguishes certificate failures`, async t => {
    const calls = transport(t, { exitCode });
    const errors = [];
    assert.equal(await fetchImageWidth(url, {
      resolveHostname: publicDns, onImageFailure: failure => errors.push(failure),
    }), null);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].reason, "fetch_error");
    assert.equal(errors[0].noResponse, exitCode === 60 ? undefined : true);
    assert.equal(errors[0].widthOutcome, exitCode === 60 ? "certificate" : "connect");
    assert.equal(calls.length, 1);
  });
}

test("CBC deadline destroys a stalled child process", async t => {
  const calls = transport(t, { bytes: null, stalled: true });
  const errors = [];
  assert.equal(await fetchImageWidth(url, {
    resolveHostname: publicDns, imageTimeoutMs: 20, onImageFailure: failure => errors.push(failure.reason),
  }), null);
  assert.deepEqual(errors, ["request_timeout"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].child.stdout.destroyed, true);
  assert.equal(calls[0].child.killed, true);
});

test("CBC ignores bytes beyond the requested range", async t => {
  const calls = transport(t, { bytes: Buffer.concat([Buffer.alloc(65536), jpeg]), stalled: true });
  assert.equal(await fetchImageWidth(url, { resolveHostname: publicDns, imageTimeoutMs: 100 }), null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].child.stdout.destroyed, true);
  assert.equal(calls[0].child.killed, true);
});

for (const [status, image] of [[403, url], [429, url], [302, sbsImage]]) {
  test(`Pinned image HTTP ${status} stops without retry or redirect`, async t => {
    const calls = transport(t, { status });
    const errors = [];
    assert.equal(await fetchImageWidth(image, {
      resolveHostname: publicDns, publisherOnly: true, onImageFailure: failure => errors.push(failure),
    }), null);
    assert.deepEqual(errors, [{ reason: "http_status", status }]);
    assertPinnedRequest(calls, image);
  });
}

test("SBS pins only the exact story photo URL", async t => {
  const calls = transport(t);
  for (const image of [
    sbsImage.replace("https:", "http:"),
    sbsImage.replace("img.sbs.co.kr", "img.sbs.co.kr.example"),
    sbsImage.replace("img.sbs.co.kr", "img.sbs.co.kr:8443"),
    sbsImage.replace("img.sbs.co.kr", "user@img.sbs.co.kr"),
    sbsImage.replace("/20261229/", "/2026122/"),
    sbsImage.replace("_1280.jpg", "_640.jpg"),
    sbsImage + "?size=1280",
  ]) {
    assert.equal(await fetchImageWidth(image, { resolveHostname: publicDns, publisherOnly: true }), null);
  }
  assert.equal(calls.length, 0);
});

test("CBC private DNS is blocked before connecting", async t => {
  const calls = transport(t);
  assert.equal(await fetchImageWidth(url, {
    resolveHostname: async () => [{ address: "10.0.0.1", family: 4 }], imageTimeoutMs: 100,
  }), null);
  assert.equal(calls.length, 0);
});
