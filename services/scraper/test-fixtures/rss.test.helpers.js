const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const { imageSource } = require("../imageSource");

function rssFixture({
  feed, article, items, sub = "politics", budget = 1, articleImage, retryAt, expectF5Agent, stream,
}) {
  function setup({
    items: content = items, feed: expectedFeed = feed, budget: limit = budget,
    status = 200, feedType = "application/rss+xml", fail = false,
  } = {}) {
    const calls = [];
    let charges = 0;
    const options = {
      publisherOnly: true, allowRssFallback: false, maxTransientRetries: 0,
      takePublisherRequest() {
        if (charges >= limit) return false;
        charges++;
        return true;
      },
      resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchImpl: async (url, request) => {
        calls.push({ url, request });
        if (url === article && articleImage) {
          return new Response(`<meta property="og:image" content="${articleImage}">`, { headers: { "content-type": "text/html" } });
        }
        if (fail) throw new Error("Fixture feed unavailable");
        const xml = `<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>${content}</channel></rss>`;
        const headers = new Headers({ "content-type": feedType });
        if (stream) return { ok: status === 200, status, headers, body: Readable.from([xml]) };
        return new Response(xml, { status, headers });
      },
    };
    if (!articleImage) {
      options.fetchArticleImageImpl = async url => { calls.push({ url }); return ""; };
    }
    return {
      get requests() { return calls.map(call => call.url); },
      get fetches() { return calls.filter(call => call.request); },
      get charges() { return charges; },
      async resolve(url = article, overrides = {}) {
        const result = await imageSource({ url, sub, ...overrides }, options);
        // The resolver catches fetch failures, so assert request details outside the mock.
        for (const { url: target, request } of this.fetches) {
          assert.equal(request.redirect, "manual");
          if (articleImage && target === article) continue;
          assert.equal(target, expectedFeed);
          if (expectF5Agent) assert.match(request.headers["User-Agent"], /^F5News\//);
        }
        return result;
      },
    };
  }

  async function assertMiss(options) {
    const run = setup(options);
    assert.equal(await run.resolve(), "");
    assert.equal(await run.resolve(article, { thumbnailQualityCheckedAt: retryAt }), "");
    assert.deepEqual(run.requests, options.budget === 0 ? [] : [feed]);
    assert.equal(run.charges, run.requests.length);
  }

  async function assertFeedFailures(extra = []) {
    for (const options of [{ items: "" }, { status: 403 }, { status: 429 }, { budget: 0 }, ...extra]) {
      await assertMiss(options);
    }
  }

  async function assertArticleRetry(thumbnailQualityCheckedAt, retrySub = sub) {
    for (const budget of [0, 1]) {
      const run = setup({ budget });
      assert.equal(await run.resolve(article, { thumbnailQualityCheckedAt, sub: retrySub }), budget ? articleImage : "");
      assert.deepEqual(run.requests, budget ? [article] : []);
      assert.equal(run.charges, budget);
    }
  }

  return { setup, assertMiss, assertFeedFailures, assertArticleRetry };
}

module.exports = { rssFixture };
