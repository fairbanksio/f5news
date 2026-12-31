const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const test = require("node:test");
const { imageSource, fetchImageWidth } = require("./imageSource");

const id = "2026121701020312345";
const article = `https://view.asiae.co.kr/en/article/IT/${id}`;
const canonical = `https://www.asiae.co.kr/en/article/${id}`;
const image = "https://cphoto.asiae.co.kr/listimglink/1/2026121701020398765_1797460000.jpg";
const canonicalTag = `<link rel="canonical" href="${canonical}">`;
const urlTag = `<meta property="og:url" content="${canonical}">`;
const imageTag = `<meta property="og:image" content="${image}">`;
const head = `<html><head>${canonicalTag}${urlTag}${imageTag}</head>`;
const request = { url: article, method: "GET", redirect: "manual" };

function setup({ markup = head, status = 200, budget = 1 } = {}) {
  const requests = [];
  const fallbacks = [];
  let charged = 0;
  const options = {
    publisherOnly: true, timeoutMs: 2000, maxTransientRetries: 0,
    takePublisherRequest: () => charged++ < budget,
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (url, { method = "GET", redirect }) => {
      requests.push({ url, method, redirect });
      const body = new Readable({ read() {} });
      body.push(Buffer.from(markup));
      // A complete head must resolve even if the rest of the article stalls.
      if (!markup.endsWith("</head>")) body.push(null);
      return { ok: status === 200, status, headers: new Headers({ "content-type": "text/html; charset=utf-8" }), body };
    },
    fetchArticleImageImpl: async url => { fallbacks.push(url); return ""; },
  };
  return { requests, fallbacks, resolve: () => imageSource({ sub: "worldnews", url: article }, options) };
}

test("Asia Economy caches one request for matching canonical, Open Graph URL, and image", async () => {
  const run = setup();
  assert.equal(await run.resolve(), image);
  assert.equal(await run.resolve(), image);
  assert.deepEqual(run.requests, [request]);
  assert.deepEqual(run.fallbacks, []);
});

test("Asia Economy stops on mismatched metadata, an unsafe image, a 403, or budget denial", async () => {
  const otherId = "2026121701020312346";
  const invalid = [
    head.replace("</head>", ""),
    head.replace("<head>", "<head>" + " ".repeat(16384)),
    head.replace(canonicalTag, canonicalTag.replace(id, otherId)),
    head.replace(urlTag, urlTag.replace(id, otherId)),
    head.replace(imageTag, imageTag + imageTag),
    head.replace(image, image.replace("cphoto.asiae.co.kr", "cphoto.asiae.co.kr.example")),
  ];
  for (const config of [...invalid.map(markup => ({ markup })), { status: 403 }, { budget: 0 }]) {
    const run = setup(config);
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, config.budget === 0 ? [] : [request]);
    assert.deepEqual(run.fallbacks, []);
  }
});

test("Asia Economy image checks stop at the first redirect", async () => {
  const calls = [];
  const width = await fetchImageWidth(image, {
    publisherOnly: true, noImageRedirects: true,
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async url => {
      calls.push(url);
      return Response.redirect("https://example.com/unrelated.jpg");
    },
  });
  assert.equal(width, null);
  assert.deepEqual(calls, [image]);
});
