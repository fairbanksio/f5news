const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const article = "https://www.straitstimes.com/singapore/transport/example-story";
const image = `https://cassette.sphdigital.com.sg/image/straitstimes/${"a1".repeat(32)}?t=og`;
const canonical = `<link rel="canonical" href="${article}">`;
const ogUrl = `<meta property="og:url" content="${article}">`;
const ogImage = `<meta property="og:image" content="${image}">`;
const html = `<html><head>${canonical}${ogUrl}${ogImage}
<meta property="og:title" content="Updated publisher headline">
</head><body></body></html>`;

function setup({ body = html, status = 200, budget = 1 } = {}) {
  const requests = [];
  const fallbackRequests = [];
  let budgetChecks = 0;
  const options = {
    publisherOnly: true,
    takePublisherRequest: () => ++budgetChecks <= budget,
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (url, request) => {
      requests.push({ url, headers: new Headers(request.headers), redirect: request.redirect });
      return new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } });
    },
    fetchArticleImageImpl: async url => { fallbackRequests.push(url); return ""; },
  };
  return {
    requests, fallbackRequests,
    get budgetChecks() { return budgetChecks; },
    resolve: (url = article) => imageSource({ sub: "news", title: "Original listing headline", url }, options),
  };
}

test("Straits Times reuses an exact article cover after stripping campaign tags and fragments", async () => {
  for (const section of ["singapore", "asia", "world"]) {
    const url = article.replace("/singapore/", `/${section}/`);
    const run = setup({ body: html.replaceAll(article, url) });
    assert.equal(await run.resolve(url + "?utm_source=fixture&utm_campaign=test#share"), image);
    assert.equal(await run.resolve(url), image);
    assert.deepEqual(run.requests.map(request => request.url), [url]);
    assert.equal(run.requests[0].headers.get("user-agent"), "F5News/1.0 (+https://f5.news)");
    assert.equal(run.requests[0].redirect, "manual");
    assert.equal(run.budgetChecks, 1);
    assert.deepEqual(run.fallbackRequests, []);
  }
});

test("Straits Times does not reuse a stripped route when a query changes the article URL", async () => {
  const run = setup();
  assert.equal(await run.resolve(), image);
  const variant = article + "?edition=local&utm_source=fixture";
  assert.equal(await run.resolve(variant), "");
  assert.deepEqual(run.requests.map(request => request.url), [article]);
  assert.ok(run.fallbackRequests.every(url => new URL(url).searchParams.has("edition")));
});

test("Straits Times limits the verified route to article paths on its HTTPS host", async () => {
  for (const url of [
    article.replace("https:", "http:"),
    article.replace("www.", "fixture@www."),
    article.replace("www.straitstimes.com", "straitstimes.com"),
    article.replace("/singapore/", "/business/"),
    article.replace("/transport/example-story", ""),
    article.replace("example-story", "Example-Story"),
  ]) {
    const run = setup({ body: html.replaceAll(article, url) });
    assert.equal(await run.resolve(url), "");
    assert.deepEqual(run.requests, []);
  }
});

test("Straits Times requires one exact canonical URL, one exact Open Graph URL, and one trusted image", async () => {
  const otherArticle = article.replace("example-story", "different-story");
  for (const body of [
    html.replace(canonical, ""),
    html.replace(canonical, canonical.repeat(2)),
    html.replace(canonical, canonical.replace(article, otherArticle)),
    html.replace(ogUrl, ""),
    html.replace(ogUrl, ogUrl.repeat(2)),
    html.replace(ogUrl, ogUrl.replace(article, otherArticle)),
    html.replace(ogImage, ogImage.repeat(2)),
    html.replace(image, image.replace("cassette.sphdigital.com.sg", "cdn.example")),
    html.replace(image, image.replace("a1a1", "a1aA")),
    html.replace(image, image + "&width=200"),
  ]) {
    const run = setup({ body });
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests.map(request => request.url), [article]);
    assert.deepEqual(run.fallbackRequests, []);
  }
});

test("Straits Times stops after throttling or request budget denial", async () => {
  const throttled = setup({ status: 429 });
  assert.equal(await throttled.resolve(), "");
  assert.equal(await throttled.resolve(), "");
  assert.deepEqual(throttled.requests.map(request => request.url), [article]);
  assert.deepEqual(throttled.fallbackRequests, []);

  const denied = setup({ budget: 0 });
  assert.equal(await denied.resolve(), "");
  assert.equal(denied.budgetChecks, 1);
  assert.deepEqual(denied.requests, []);
  assert.deepEqual(denied.fallbackRequests, []);
});
