const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const article = "https://www.al.com/politics/2026/12/council-reviews-funding-proposal.html";
const social = "https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=al.com&limit=50&filter=posts_no_replies";
const short = "https://mrf.lu/Fixture1";
const did = "did:plc:efaygq5wmdltls3erhg57gyp";
const cid = "bafyfixture";
const image = `https://cdn.bsky.app/img/feed_fullsize/plain/${did}/${cid}`;

function card(text = "Council reviews funding proposal ☀", key = "fixture") {
  const prefix = `${text} `;
  return { post: {
    uri: `at://${did}/app.bsky.feed.post/${key}`,
    author: { did, handle: "al.com" },
    record: {
      $type: "app.bsky.feed.post", createdAt: "2026-12-18T19:00:00Z",
      text: prefix + short,
      facets: [{ index: { byteStart: Buffer.byteLength(prefix), byteEnd: Buffer.byteLength(prefix + short) },
        features: [{ $type: "app.bsky.richtext.facet#link", uri: short }] }],
      embed: { $type: "app.bsky.embed.images", images: [{ alt: "Example council meeting", image: {
        $type: "blob", ref: { $link: cid }, mimeType: "image/jpeg", size: 12345,
      } }] },
    },
    embed: { $type: "app.bsky.embed.images#view", images: [{
      fullsize: image, thumb: image.replace("feed_fullsize", "feed_thumbnail"), alt: "Example council meeting",
    }] },
  } };
}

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
    resolve: (url = article) => imageSource({ sub: "politics", url, title: "Example headline" }, options) };
}
const expected = [{ url: social, method: "GET" }, { url: short, method: "HEAD" }];

test("AL Politics verifies the exact destination and caches the feed and redirect", async () => {
  const run = setup();
  assert.equal(await run.resolve(article + "?source=post"), image);
  assert.equal(await run.resolve(), image);
  assert.deepEqual(run.requests, expected);
  assert.equal(run.articles, 0);
});

test("AL Politics selects the unique best slug match", async () => {
  const other = card("Council reviews separate zoning changes", "less");
  other.post.record.text = other.post.record.text.replace("Fixture1", "Fixture2");
  other.post.record.facets[0].features[0].uri = short.replace("Fixture1", "Fixture2");
  const run = setup({ feed: [other, card()] });
  assert.equal(await run.resolve(), image);
  assert.deepEqual(run.requests, expected);
  assert.equal(run.articles, 0);
});

test("AL Politics rejects weak and ambiguous slug matches before resolving links", async () => {
  for (const [feed, url, requests = [expected[0]]] of [
    [[card("Council speaks about unrelated matters")], article],
    [[card("Alabama council")], "https://www.al.com/politics/2026/12/alabama-council-votes.html"],
    [[card("New tax plan")], "https://www.al.com/politics/2026/12/new-tax-plan.html", []],
    [[card(), card(undefined, "second")], article],
  ]) {
    const run = setup({ feed });
    assert.equal(await run.resolve(url), "");
    assert.deepEqual(run.requests, requests);
    assert.equal(run.articles, 0);
  }
});

test("AL Politics rejects mismatched authors, images and link facets", async () => {
  const changes = [
    x => { x.reason = { $type: "app.bsky.feed.defs#reasonRepost" }; },
    x => { x.post.author.did = "did:plc:other"; },
    x => { x.post.author.handle = "other.example"; },
    x => { x.post.uri = "at://did:plc:other/app.bsky.feed.post/fixture"; },
    x => { x.post.record.$type = "app.bsky.feed.repost"; },
    x => { x.post.record.embed.images.push(x.post.record.embed.images[0]); },
    x => { x.post.embed.images.push(x.post.embed.images[0]); },
    x => { x.post.record.embed.images[0].image.ref.$link = "bafyother"; },
    x => { x.post.embed.images[0].fullsize = image.replace(did, "did:plc:other"); },
    x => { x.post.embed.images[0].fullsize = image.replace("cdn.bsky.app", "cdn.bsky.app.example"); },
    x => { x.post.embed.images[0].fullsize = image + "?unexpected=1"; },
    x => { x.post.record.facets[0].index.byteStart += 1; },
    x => { x.post.record.facets[0].features[0].uri = "https://mrf.lu.example/Fixture1"; },
    x => { x.post.record.facets.push(x.post.record.facets[0]); },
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

test("AL Politics never follows wrong or unsafe redirect destinations", async () => {
  for (const location of [
    article.replace("funding", "housing"), article.replace("politics", "news"),
    article.replace("www.al.com", "www.al.com.example"),
    article.replace("www.al.com", "user@www.al.com"),
    article.replace("www.al.com", "www.al.com:8443"),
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

test("AL Politics misses and exhausted budgets never call article pages", async () => {
  for (const options of [{ feed: [] }, { budget: 0 }, { budget: 1 }, { feedStatus: 403 }]) {
    const run = setup(options);
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, options.budget === 0 ? [] : [expected[0]]);
    assert.equal(run.articles, 0);
  }
});
