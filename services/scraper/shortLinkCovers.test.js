const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const title = "Example officials review funding after public council vote";

for (const { name, article, handle, shortHost, did, sub } of [
  { name: "USA Today", article: "https://www.usatoday.com/story/news/politics/2026/12/21/example-officials-review-council-funding/12345678901/",
    handle: "usatoday.com", shortHost: "bit.ly", did: "did:plc:2h5oj7dfciesiknuazc3s3mo", sub: "politics" },
  { name: "Financial Times", article: "https://www.ft.com/content/12345678-abcd-1234-abcd-123456789abc",
    handle: "financialtimes.com", shortHost: "ft.trib.al", did: "did:plc:5u54z2qgkq43dh2nzwzdbbhb", sub: "politics" },
  { name: "Bloomberg", article: "https://www.bloomberg.com/news/articles/2026-12-22/example-officials-review-council-funding",
    handle: "bloomberg.com", shortHost: "bloom.bg", did: "did:plc:uewxgchsjy4kmtu7dcxa77us", sub: "politics" },
  { name: "Reuters", article: "https://www.reuters.com/legal/government/example-officials-review-council-funding-2026-12-18/",
    handle: "reuters.com", shortHost: "reut.rs", did: "did:plc:jbvnehrrdqoulco4rf5gxg5r", sub: "news" },
]) {
  const social = `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${handle}&limit=50&filter=posts_no_replies`;
  const short = `https://${shortHost}/Fixture1`;
  const host = new URL(article).hostname;
  const cid = "bafyfixture";
  const thumb = `https://cdn.bsky.app/img/feed_thumbnail/plain/${did}/${cid}`;
  const card = () => ({ post: {
    uri: `at://${did}/app.bsky.feed.post/fixture`,
    author: { did, handle },
    record: {
      $type: "app.bsky.feed.post", createdAt: "2026-12-17T19:00:00Z",
      text: `${title} ${short}`,
      embed: { $type: "app.bsky.embed.external", external: {
        uri: short, title, description: "Example summary.",
        thumb: { $type: "blob", ref: { $link: cid }, mimeType: "image/jpeg", size: 12345 },
      } },
    },
    embed: { $type: "app.bsky.embed.external#view", external: {
      uri: short, title, description: "Example summary.", thumb,
    } },
  } });

  const withTitle = headline => {
    const entry = card();
    entry.post.record.text = `${headline} ${short}`;
    entry.post.record.embed.external.title = headline;
    entry.post.embed.external.title = headline;
    return entry;
  };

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
      resolve: (url = article, headline = title) => imageSource({ sub, url, title: headline }, options) };
  }
  const expected = [{ url: social, method: "GET" }, { url: short, method: "HEAD" }];

  if (name === "Financial Times") {
    const fiveWords = "Example councillors reconsider regional funding";

    test("Financial Times accepts a normalized five-word title only with an exact redirect", async () => {
      for (const [location, result] of [
        [article + "?tracking=fixture", thumb],
        [article + "/other", ""],
      ]) {
        const run = setup({ feed: [withTitle(fiveWords)], location });
        assert.equal(await run.resolve(article, fiveWords.toUpperCase() + "!"), result);
        assert.deepEqual(run.requests, expected);
        assert.equal(run.articles, 0);
      }
    });

    test("Financial Times rejects ambiguous, extended and undersized five-word candidates before checking links", async () => {
      for (const [feed, headline] of [
        [[withTitle(fiveWords), withTitle(fiveWords)], fiveWords],
        [[withTitle(fiveWords)], "The " + fiveWords],
        [[withTitle("The " + fiveWords)], fiveWords],
        [[withTitle("Small teams seek new goals")], "Small teams seek new goals"],
        [[withTitle("Example councillors reconsider funding")], "Example councillors reconsider funding"],
      ]) {
        const run = setup({ feed });
        assert.equal(await run.resolve(article, headline), "");
        assert.deepEqual(run.requests, [expected[0]]);
        assert.equal(run.articles, 0);
      }
    });
  }

  if (name === "Bloomberg") {
    const headline = "Example officials review council funding after the public vote";
    const revised = "Example officials review council emergency budget after the public vote";

    test("Bloomberg requires an exact redirect even after a short headline revision", async () => {
      for (const [location, result] of [[article + "?source=fixture", thumb], [article + "-other", ""]]) {
        const run = setup({ feed: [withTitle(revised)], location });
        assert.equal(await run.resolve(article, headline), result);
        assert.deepEqual(run.requests, expected);
        assert.equal(run.articles, 0);
      }
    });

    test("Bloomberg skips ambiguous, broad and weak headline matches before checking links", async () => {
      for (const feed of [
        [withTitle(headline), withTitle(revised)],
        [withTitle(headline.replace("funding", "emergency regional spending"))],
        [withTitle(headline.replace("council funding", "regional spending"))],
        [withTitle(headline.replace("public", "closed"))],
        [withTitle(headline.replace("review", "discuss"))],
        [withTitle(headline.replace("funding", ""))],
      ]) {
        const run = setup({ feed });
        assert.equal(await run.resolve(article, headline), "");
        assert.deepEqual(run.requests, [expected[0]]);
        assert.equal(run.articles, 0);
      }
    });

    test("Bloomberg rejects a thumbnail reused for a different official story before checking links", async () => {
      const other = withTitle("Example lawmakers approve a separate regional transport proposal");
      other.post.uri = `at://${did}/app.bsky.feed.post/other`;
      other.post.record.text = "A separate transport proposal.";
      other.post.record.embed.external.uri = `https://${shortHost}/Fixture2`;
      other.post.embed.external.uri = `https://${shortHost}/Fixture2`;
      const run = setup({ feed: [card(), other] });
      assert.equal(await run.resolve(), "");
      assert.deepEqual(run.requests, [expected[0]]);
      assert.equal(run.articles, 0);
    });
  }

  test(`${name} verifies an exact redirect destination and caches both bounded requests`, async () => {
    const run = setup();
    assert.equal(await run.resolve(article + "?source=post"), thumb);
    assert.equal(await run.resolve(), thumb);
    assert.deepEqual(run.requests, expected);
    assert.equal(run.articles, 0);
  });

  test(`${name} normalizes case and punctuation and allows one leading word`, async () => {
    for (const headline of [title.toUpperCase() + "!", "The " + title, title.split(" ").slice(1).join(" ")]) {
      const run = setup();
      assert.equal(await run.resolve(article, headline), thumb);
      assert.deepEqual(run.requests, expected);
      assert.equal(run.articles, 0);
    }
  });

  test(`${name} rejects short, unrelated and ambiguous titles before checking links`, async () => {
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

  test(`${name} rejects untrusted authors, records, short links and image references`, async () => {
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
      x => { x.post.record.embed.external.uri = x.post.embed.external.uri = `https://${shortHost}.example/Fixture1`; },
      x => { x.post.record.embed.external.uri = x.post.embed.external.uri = `http://${shortHost}/Fixture1`; },
      x => { x.post.record.embed.external.uri = x.post.embed.external.uri = `https://user@${shortHost}/Fixture1`; },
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

  test(`${name} accepts only an exact HTTPS canonical redirect and never follows it`, async () => {
    for (const location of [
      article.replace("1", "9"),
      article.replace(host, host + ".example"),
      article.replace(host, "user@" + host),
      article.replace(host, host + ":8443"),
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

  test(`${name} misses and denied budgets never request article pages`, async () => {
    for (const options of [{ feed: [] }, { budget: 0 }, { budget: 1 }, { feedStatus: 403 }]) {
      const run = setup(options);
      assert.equal(await run.resolve(), "");
      assert.deepEqual(run.requests, options.budget === 0 ? [] : [expected[0]]);
      assert.equal(run.articles, 0);
    }
  });
}
