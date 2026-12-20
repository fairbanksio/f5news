const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const feed = "https://feeds.texastribune.org/feeds/main/";
const article = "https://www.texastribune.org/2026/12/10/example-local-story/";
const link = "https://feeds.texastribune.org/link/16799/12345678/example-local-story";
const cover = "https://i0.wp.com/www.texastribune.org/wp-content/uploads/2026/12/example.jpg?fit=1024%2C683&ssl=1";
const media = (url = cover, type = "image/jpeg") =>
  `<media:content type="${type}" url="${url.replaceAll("&", "&amp;")}"><media:thumbnail url="${url.replaceAll("&", "&amp;")}" /></media:content>`;
const item = (options = {}) => `<item><link>${options.link || link}</link><pubDate>${options.date || "Fri, 11 Dec 2026 04:30:00 +0000"}</pubDate>${options.content ?? media()}</item>`;
const response = content => ({
  ok: true, status: 200, headers: { get: name => name.toLowerCase() === "content-type" ? "application/rss+xml" : null },
  body: Readable.from([`<rss xmlns:media="http://search.yahoo.com/mrss/"><channel>${content}</channel></rss>`]),
});
const optionsFor = fetchImpl => ({
  publisherOnly: true, allowRssFallback: false, maxTransientRetries: 0,
  resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
  fetchArticleImageImpl: async () => "unexpected article request",
  takePublisherRequest: () => true, fetchImpl,
});

test("Texas Tribune shares a cached feed and decodes image entities", async () => {
  const requests = [];
  let charges = 0;
  const options = {
    ...optionsFor(async url => { requests.push(url); assert.equal(url, feed); return response(item()); }),
    takePublisherRequest: () => ++charges === 1,
  };
  assert.deepEqual(await Promise.all([
    imageSource({ url: article + "?ref=share#photo" }, options),
    imageSource({ url: article.replace("www.texastribune.org", "texastribune.org") }, options),
  ]), [cover, cover]);
  assert.equal(await imageSource({ url: article.replace("example-local-story", "example-local-story-update") }, options), "");
  assert.equal(await imageSource({ url: article.replace("/12/10/", "/12/11/") }, options), "");
  assert.deepEqual(requests, [feed]);
  assert.equal(charges, 1);
});

test("Texas Tribune uses Central dates across summer and winter UTC rollovers", async () => {
  for (const [date, path] of [
    ["Fri, 11 Dec 2026 04:30:00 +0000", "/2026/12/10/"],
    ["Thu, 11 Jun 2026 04:30:00 +0000", "/2026/06/10/"],
    ["Thu, 11 Jun 2026 05:30:00 +0000", "/2026/06/11/"],
  ]) {
    const options = optionsFor(async url => { assert.equal(url, feed); return response(item({ date })); });
    assert.equal(await imageSource({ url: article.replace("/2026/12/10/", path) }, options), cover);
  }
});

test("Texas Tribune rejects mismatched links, dates and ambiguous media", async () => {
  for (const content of [
    item() + item({ content: media(cover.replace("example.jpg", "other.jpg")) }),
    item({ link: link + "-update" }),
    item({ link: link.replace("/16799/", "/99999/") }),
    item({ link: link.replace("/12345678/", "/not-a-number/") }),
    item({ link: link.replace("feeds.texastribune.org", "feeds.texastribune.org.example") }),
    item({ date: "invalid" }),
    item({ date: "Thu, 10 Dec 2026 04:30:00 +0000" }),
    item({ content: media() + media(cover.replace("example.jpg", "other.jpg")) }),
    item({ content: `<media:thumbnail url="${cover}" />` }),
  ]) {
    const requests = [];
    const options = optionsFor(async url => { requests.push(url); return response(content); });
    assert.equal(await imageSource({ url: article }, options), "");
    assert.deepEqual(requests, [feed]);
  }
});

test("Texas Tribune accepts only safe publisher media URLs and image MIME types", async () => {
  for (const [url, type] of [
    [cover.replace("https:", "http:"), "image/jpeg"],
    [cover.replace("https://", "https://user:pass@"), "image/jpeg"],
    [cover.replace("i0.wp.com/", "i0.wp.com:8443/"), "image/jpeg"],
    [cover.replace("i0.wp.com", "i0.wp.com.example"), "image/jpeg"],
    [cover.replace("www.texastribune.org/", "other.example/"), "image/jpeg"],
    [cover.replace("/wp-content/uploads/", "/other/"), "image/jpeg"],
    [cover, "image/gif"], [cover, "video/mp4"],
  ]) {
    assert.equal(await imageSource({ url: article }, optionsFor(async () => response(item({ content: media(url, type) })))), "");
  }
  for (const type of ["image/png", "image/webp"]) {
    const photo = cover.replace(".jpg", "." + type.split("/")[1]);
    assert.equal(await imageSource({ url: article }, optionsFor(async () => response(item({ content: media(photo, type) })))), photo);
  }
});

test("Texas Tribune budget denial does not poison its feed cache", async () => {
  let requests = 0;
  const options = optionsFor(async url => { requests += 1; assert.equal(url, feed); return response(item()); });
  assert.equal(await imageSource({ url: article }, { ...options, takePublisherRequest: () => false }), "");
  assert.equal(requests, 0);
  assert.equal(await imageSource({ url: article }, options), cover);
  assert.equal(requests, 1);
});

test("Texas Tribune caches bounded feed failures without article fallback", async () => {
  for (const mode of ["failure", "redirect", "denied", "timeout", "miss"]) {
    const requests = [];
    let charges = 0;
    const options = {
      ...optionsFor(async (url, request) => {
        requests.push({ url, request });
        if (mode === "failure") throw new Error("Synthetic failure");
        if (mode === "timeout") return new Promise(() => {});
        if (mode === "denied") return { ok: false, status: 403, headers: new Headers() };
        if (mode === "redirect") return { ok: false, status: 302, headers: { get: () => "https://example.org/feed" } };
        return response("");
      }),
      timeoutMs: 25,
      takePublisherRequest: () => { charges += 1; return true; },
    };
    assert.equal(await imageSource({ url: article }, options), "");
    assert.equal(await imageSource({ url: article }, options), "");
    assert.equal(charges, 1);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, feed);
    assert.equal(requests[0].request.redirect, "manual");
    if (mode === "timeout") assert.equal(requests[0].request.signal.aborted, true);
  }
});

test("Texas Tribune refreshes cached feeds after 30 minutes", async context => {
  let now = Date.now();
  context.mock.method(Date, "now", () => now);
  let charges = 0;
  let requests = 0;
  const options = {
    ...optionsFor(async () => { requests += 1; return response(item()); }),
    takePublisherRequest: () => { charges += 1; return true; },
  };
  assert.equal(await imageSource({ url: article }, options), cover);
  now += 30 * 60_000 - 1;
  assert.equal(await imageSource({ url: article }, options), cover);
  assert.equal(requests, 1);
  now += 1;
  assert.equal(await imageSource({ url: article }, options), cover);
  assert.equal(requests, 2);
  assert.equal(charges, 2);
});
