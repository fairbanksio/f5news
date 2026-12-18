const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const article = "https://www.ft.com/content/12345678-abcd-1234-abcd-123456789abc";
const title = "Example officials review funding after public council vote";
const social = "https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=financialtimes.com&limit=50&filter=posts_no_replies";
const short = "https://ft.trib.al/Fixture1";
const did = "did:plc:5u54z2qgkq43dh2nzwzdbbhb";
const cid = "bafyfixture";
const thumb = `https://cdn.bsky.app/img/feed_thumbnail/plain/${did}/${cid}`;
const card = () => ({ post: {
  uri: `at://${did}/app.bsky.feed.post/fixture`,
  author: { did, handle: "financialtimes.com" },
  record: {
    $type: "app.bsky.feed.post", createdAt: "2026-12-17T19:00:00Z",
    text: `${title} ft.trib.al/Fixture1`,
    embed: { $type: "app.bsky.embed.external", external: {
      uri: short, title, description: "Example summary.",
      thumb: { $type: "blob", ref: { $link: cid }, mimeType: "image/jpeg", size: 12345 },
    } },
  },
  embed: { $type: "app.bsky.embed.external#view", external: {
    uri: short, title, description: "Example summary.", thumb,
  } },
} });

function setup({ feed = [card()], budget = 2, status = 302, location = article + "?tracking=fixture", feedStatus = 200 } = {}) {
  const requests = [];
  let articles = 0;
  const options = {
    publisherOnly: true, allowRssFallback: false,
    takePublisherRequest: () => requests.length < budget,
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (url, request) => {
      requests.push({ url, method: request.method || "GET" });
      assert.equal(request.redirect, "manual");
      if (url === social) {
        assert.equal(request.method || "GET", "GET");
        return { ok: feedStatus === 200, status: feedStatus,
          headers: new Headers({ "content-type": "application/json" }), text: async () => JSON.stringify({ feed }) };
      }
      assert.equal(url, short);
      assert.equal(request.method, "HEAD");
      return { ok: status >= 200 && status < 300, status,
        headers: new Headers(location ? { location } : {}) };
    },
    fetchArticleImageImpl: async () => { articles += 1; return ""; },
  };
  return { requests, get articles() { return articles; },
    resolve: (url = article, headline = title) => imageSource({ sub: "politics", url, title: headline }, options) };
}
const expected = [{ url: social, method: "GET" }, { url: short, method: "HEAD" }];

test("Financial Times verifies an exact redirect destination and caches both bounded requests", async () => {
  const run = setup();
  assert.equal(await run.resolve(article + "?source=post"), thumb);
  assert.equal(await run.resolve(), thumb);
  assert.deepEqual(run.requests, expected);
  assert.equal(run.articles, 0);
});

test("Financial Times normalizes case and punctuation and allows one leading word", async () => {
  for (const headline of [title.toUpperCase() + "!", "The " + title, title.split(" ").slice(1).join(" ")]) {
    const run = setup();
    assert.equal(await run.resolve(article, headline), thumb);
    assert.deepEqual(run.requests, expected);
    assert.equal(run.articles, 0);
  }
});

test("Financial Times rejects short, unrelated and ambiguous titles before checking links", async () => {
  for (const [feed, headline] of [
    [[card()], "Brief council vote"], [[card()], "A very different headline about another public funding vote"],
    [[card(), card()], title],
    [[card(), { ...card(), post: { ...card().post, uri: `at://${did}/app.bsky.feed.post/second` } }], title],
  ]) {
    const run = setup({ feed });
    assert.equal(await run.resolve(article, headline), "");
    assert.deepEqual(run.requests, [expected[0]]);
    assert.equal(run.articles, 0);
  }
});

test("Financial Times rejects untrusted authors, records, short links and image references", async () => {
  const changes = [
    x => { x.reason = { $type: "app.bsky.feed.defs#reasonRepost" }; },
    x => { x.post.author.did = "did:plc:other"; },
    x => { x.post.author.handle = "other.example"; },
    x => { x.post.uri = `at://did:plc:other/app.bsky.feed.post/fixture`; },
    x => { x.post.uri = `at://${did}/app.bsky.feed.like/fixture`; },
    x => { x.post.record.$type = "app.bsky.feed.repost"; },
    x => { x.post.record.embed.$type = "app.bsky.embed.recordWithMedia"; },
    x => { x.post.embed.$type = "app.bsky.embed.images#view"; },
    x => { x.post.record.embed.external.uri = short + "Other"; },
    x => { x.post.embed.external.uri = short + "Other"; },
    x => { x.post.record.embed.external.uri = x.post.embed.external.uri = "https://ft.trib.al.example/Fixture1"; },
    x => { x.post.record.embed.external.uri = x.post.embed.external.uri = "http://ft.trib.al/Fixture1"; },
    x => { x.post.record.embed.external.uri = x.post.embed.external.uri = "https://user@ft.trib.al/Fixture1"; },
    x => { x.post.record.embed.external.uri = x.post.embed.external.uri = short + "?unexpected=1"; },
    x => { x.post.record.embed.external.thumb.ref.$link = "bafyother"; },
    x => { delete x.post.record.embed.external.thumb; },
    x => { x.post.embed.external.thumb = thumb.replace("cdn.bsky.app", "cdn.bsky.app.example"); },
    x => { x.post.embed.external.thumb = thumb.replace(did, "did:plc:other"); },
    x => { x.post.embed.external.thumb = thumb + "?unexpected=1"; },
  ];
  for (const change of changes) {
    const entry = card();
    change(entry);
    const run = setup({ feed: [entry] });
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, [expected[0]]);
    assert.equal(run.articles, 0);
  }
});

test("Financial Times accepts only an exact HTTPS canonical redirect and never follows it", async () => {
  for (const location of [
    article.replace("123456789abc", "123456789abd"),
    article.replace("www.ft.com", "www.ft.com.example"),
    article.replace("www.ft.com", "user@www.ft.com"),
    article.replace("www.ft.com", "www.ft.com:8443"),
    article.replace("https:", "http:"), article + "/other", article + "#fragment", short,
  ]) {
    const run = setup({ location });
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, expected);
    assert.equal(run.articles, 0);
  }
  for (const status of [200, 403, 429]) {
    const run = setup({ status });
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, expected);
    assert.equal(run.articles, 0);
  }
});

test("Financial Times misses and denied budgets never request article pages", async () => {
  for (const options of [{ feed: [] }, { budget: 0 }, { budget: 1 }, { feedStatus: 403 }]) {
    const run = setup(options);
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, options.budget === 0 ? [] : [expected[0]]);
    assert.equal(run.articles, 0);
  }
});
