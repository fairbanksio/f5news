const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const article = "https://www.5newsonline.com/article/news/politics/national-politics/example-council-vote/527-12345678-abcd-1234-abcd-123456789abc";
const feed = "https://www.5newsonline.com/feeds/syndication/rss/news";
const image = "https://media.tegna-media.com/assets/KFSM/images/12345678-abcd-1234-abcd-123456789abc/20261218T120000/12345678-abcd-1234-abcd-123456789abc_750x422.jpg";

function setup({ link = article + "?source=feed", enclosure = image, type = "image/jpeg" } = {}) {
  const requests = [];
  let remaining = 1;
  let articleRequests = 0;
  const options = {
    publisherOnly: true, allowRssFallback: false, maxTransientRetries: 0, maxRedirects: 1,
    takePublisherRequest: () => remaining > 0 && Boolean(remaining--),
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (url, request) => {
      requests.push(url);
      assert.equal(url, feed);
      assert.equal(request.redirect, "manual");
      return { ok: true, status: 200,
        headers: { get: name => name === "content-type" ? "application/rss+xml" : null },
        body: Readable.from([`<rss><channel><item><link>${link}</link><enclosure url="${enclosure}" length="750" type="${type}" /></item></channel></rss>`]) };
    },
    fetchArticleImageImpl: async () => { articleRequests += 1; return ""; },
  };
  return { requests, get articleRequests() { return articleRequests; },
    resolve: (url = article) => imageSource({ sub: "politics", url }, options) };
}

test("5NEWS shares one cached scheduled RSS lookup and matches the full article link without a GUID", async () => {
  const run = setup();
  assert.equal(await run.resolve(article + "?source=post"), image);
  assert.equal(await run.resolve(), image);
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.articleRequests, 0);
});

test("5NEWS never borrows another article or station enclosure", async () => {
  for (const options of [
    { link: article.replace("example-council-vote", "different-council-vote") },
    { link: article.replace("123456789abc", "123456789abd") },
    { link: article.replace("www.5newsonline.com", "unrelated.example") },
    { enclosure: image.replace("/KFSM/", "/WKYC/") },
    { enclosure: image.replace("media.tegna-media.com", "media.tegna-media.com.example") },
    { type: "video/mp4" },
  ]) {
    const run = setup(options);
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, [feed]);
  }
});

test("5NEWS does not load its feed for an unrelated publisher", async () => {
  const run = setup();
  assert.equal(await run.resolve(article.replace("www.5newsonline.com", "unrelated.example")), "");
  assert.deepEqual(run.requests, []);
});
