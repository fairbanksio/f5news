const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource } = require("./imageSource");

// Exercise the shared scheduled cache through two independently keyed feeds.
const feed = "https://www.pbs.org/newshour/feeds/rss/world";
const article = "https://www.pbs.org/newshour/world/example";
const image = "https://d3i6fh83elv35t.cloudfront.net/static/cover.jpg";
const otherFeed = "https://www.pbs.org/newshour/feeds/rss/politics";
const otherArticle = "https://www.pbs.org/newshour/politics/example";
const xml = url => `<rss xmlns:media="http://search.yahoo.com/mrss/"><channel><item><link>${url}</link>
  <media:content url="${image}" medium="image" width="1024"/></item></channel></rss>`;

function lookup({ status = 200, body, type = "application/rss+xml", fail = false } = {}) {
  const requests = [];
  let charges = 0;
  const options = {
    publisherOnly: true, allowRssFallback: false, maxTransientRetries: 0,
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchArticleImageImpl: async url => { requests.push(url); return ""; },
    fetchImpl: async (url, request) => {
      requests.push([url, request.redirect]);
      if (fail) throw new Error("Fixture feed unavailable");
      return new Response(body ?? xml(url === otherFeed ? otherArticle : article), { status, headers: { "content-type": type } });
    },
  };
  return {
    resolve: (allowed = true, url = article, sub) => imageSource({ url, sub }, {
      ...options,
      takePublisherRequest: () => { if (allowed) charges++; return allowed; },
    }),
    verify(...feeds) {
      assert.equal(charges, feeds.length);
      assert.deepEqual(requests, feeds.map(url => [url, "manual"]));
    },
  };
}

test("scheduled RSS charges only on fetch and recovers from denied first and expired lookups", async context => {
  let now = Date.now();
  context.mock.method(Date, "now", () => now);
  const run = lookup();
  assert.equal(await run.resolve(false), "");
  run.verify();
  assert.equal(await run.resolve(), image);
  run.verify(feed);
  now += 30 * 60_000 - 1;
  assert.equal(await run.resolve(), image);
  run.verify(feed);
  assert.equal(await run.resolve(true, otherArticle), image);
  run.verify(feed, otherFeed);
  now += 1;
  assert.equal(await run.resolve(false), "");
  run.verify(feed, otherFeed);
  assert.equal(await run.resolve(), image);
  assert.equal(await run.resolve(false, otherArticle), image);
  run.verify(feed, otherFeed, feed);
});

test("scheduled RSS caches misses and failed responses without an article fallback", async () => {
  for (const failure of [
    { body: "<rss><channel/></rss>" }, { body: "not an RSS response" }, { type: "text/html" },
    { status: 403 }, { status: 429 }, { status: 503 }, { fail: true },
  ]) {
    const run = lookup(failure);
    assert.equal(await run.resolve(), "", JSON.stringify(failure));
    assert.equal(await run.resolve(), "", JSON.stringify(failure));
    run.verify(feed);
  }
});

test("publisher-specific feed guards stop on a blocked response even with budget left", async () => {
  for (const [sub, url, expectedFeed] of [
    ["news", "https://www.al.com/news/2026/12/example-council-reviews-funding.html",
      "https://www.al.com/arc/outboundfeeds/rss/?outputType=xml"],
    ["worldnews", "https://www.fastcompany.com/12345678/example-city-project",
      "https://feeds.feedburner.com/fastcompany/headlines"],
    ["worldnews", "https://euromaidanpress.com/2026/12/21/example-story/",
      "https://euromaidanpress.com/feed/"],
    ["politics", "https://people.com/example-council-funding-12345678",
      "https://feeds-api.dotdashmeredith.com/v1/rss/google/6bb3396f-8157-4dc5-8fcf-c1bd9d415be8"],
  ]) {
    const run = lookup({ status: 429 });
    assert.equal(await run.resolve(true, url, sub), "", url);
    run.verify(expectedFeed);
  }
});
