const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const handle = "timesofisrael.com";
const did = "did:plc:pcqzb7h2f5f3hyxvjuphjvdm";
const feed = `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${handle}&limit=50&filter=posts_no_replies`;
const article = "https://www.timesofisrael.com/example-council-reopens-local-park/";
const otherArticle = "https://www.timesofisrael.com/example-board-plants-trees/";
const cid = "bafkreifixture";
const otherCid = "bafkreiother";
const imageUrl = (value, authorDid = did) => `https://cdn.bsky.app/img/feed_fullsize/plain/${authorDid}/${value}`;

function card({ uri = article, visible = "", imageCid = cid, key = "fixture", account = { did, handle } } = {}) {
  const lead = "🌳 Café hosts a neighborhood meeting.\n\n";
  const link = visible || uri;
  return { post: {
    uri: `at://${account.did}/app.bsky.feed.post/${key}`,
    author: { ...account },
    record: {
      $type: "app.bsky.feed.post",
      text: lead + link,
      facets: [{
        index: { byteStart: Buffer.byteLength(lead), byteEnd: Buffer.byteLength(lead + link) },
        features: [{ $type: "app.bsky.richtext.facet#link", uri }],
      }],
      embed: { $type: "app.bsky.embed.images", images: [{
        image: { $type: "blob", ref: { $link: imageCid }, mimeType: "image/jpeg", size: 12345 },
      }] },
    },
    embed: { $type: "app.bsky.embed.images#view", images: [{ fullsize: imageUrl(imageCid, account.did) }] },
  } };
}

function setup({ entries = [card()], status = 200, feedUrl = feed, articleUrl = article } = {}) {
  const requests = [];
  let charges = 0;
  let articles = 0;
  const options = {
    publisherOnly: true,
    allowRssFallback: false,
    maxTransientRetries: 0,
    takePublisherRequest: () => {
      if (charges >= 1) return false;
      charges += 1;
      return true;
    },
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (url, request) => {
      requests.push(url);
      assert.equal(url, feedUrl);
      assert.equal(request.method || "GET", "GET");
      assert.equal(request.redirect, "manual");
      return new Response(JSON.stringify({ feed: entries }), { status, headers: { "content-type": "application/json" } });
    },
    fetchArticleImageImpl: async () => { articles += 1; return ""; },
  };
  return {
    requests,
    get charges() { return charges; },
    get articles() { return articles; },
    resolve: (url = articleUrl, sub = "news") => imageSource({ url, sub, title: "Example Cover Fixture" }, options),
  };
}

async function expectMiss(options) {
  const run = setup(options);
  assert.equal(await run.resolve(), "");
  assert.equal(await run.resolve(article, "worldnews"), "");
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
  assert.equal(run.articles, 0);
}

test("Times of Israel binds an exact story to the official image and reuses the author feed", async () => {
  const run = setup({ entries: [
    card({ uri: article + "?source=fixture", visible: "www.timesofisrael.com/example-cou..." }),
    card({ uri: otherArticle, imageCid: otherCid, key: "other" }),
  ] });
  assert.equal(await run.resolve(article + "?tracking=fixture"), imageUrl(cid));
  assert.equal(await run.resolve(otherArticle, "worldnews"), imageUrl(otherCid));
  assert.equal(await run.resolve(article.replace("local", "national")), "");
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
  assert.equal(run.articles, 0);
});

test("Times of Israel rejects competing images for the same exact story", async () => {
  await expectMiss({ entries: [card(), card({ uri: article + "?source=other", imageCid: otherCid, key: "other" })] });
});

test("Times of Israel cannot use an image from a different account", async () => {
  const entry = card();
  entry.post.author.did = "did:plc:fixture";
  await expectMiss({ entries: [entry] });
});

test("Times of Israel requires a well-formed direct link matching its visible label", async () => {
  for (const visible of ["www.timesofisrael.com/different-story...", "www.timesofisrael.com/example-cou…"]) {
    await expectMiss({ entries: [card({ visible })] });
  }
  for (const uri of [
    article.replace("https:", "http:"),
    article.replace("www.timesofisrael.com", "www.timesofisrael.com.example"),
    article.replace("www.timesofisrael.com", "user@www.timesofisrael.com"),
    article.replace("www.timesofisrael.com", "www.timesofisrael.com:8443"),
    article.replace("/example-", "/category/example-"),
    "https://www.timesofisrael.com/about/",
  ]) {
    await expectMiss({ entries: [card({ uri })] });
  }
});

test("Times of Israel skips lookups for unsupported liveblog URLs", async () => {
  const run = setup();
  assert.equal(await run.resolve("https://www.timesofisrael.com/liveblog_entry/other-story/"), "");
  assert.equal(run.articles, 0);
  assert.deepEqual(run.requests, []);
});

test("Times of Israel stops after a restricted official feed", async () => {
  await expectMiss({ status: 429 });
});

const timesAccount = { did: "did:plc:klknudxgybzgrr4nkyjm2owg", handle: "thetimes.com" };
const timesFeed = feed.replace(handle, timesAccount.handle);
const timesArticle = "https://www.thetimes.com/us/american-politics/article/committee-reopens-community-forum-abc123def";
const timesOtherArticle = "https://www.thetimes.com/us/american-politics/article/officials-publish-meeting-agenda-def456ghi";
const timesTracking = "?utm_term=Autofeed&utm_medium=Social&utm_source=Bluesky#Echobox=1798743195";
const timesCard = (overrides = {}) => card({
  account: timesAccount, uri: timesArticle + timesTracking, visible: "www.thetimes.com/us/america...", ...overrides,
});
const timesRun = entries => setup({ entries, articleUrl: timesArticle, feedUrl: timesFeed });

test("The Times uses the exact tracked article facet and reuses one feed lookup", async () => {
  const run = timesRun([timesCard(), timesCard({ uri: timesOtherArticle + timesTracking, imageCid: otherCid, key: "other" })]);
  assert.equal(await run.resolve(), imageUrl(cid, timesAccount.did));
  assert.equal(await run.resolve(timesOtherArticle, "politics"), imageUrl(otherCid, timesAccount.did));
  assert.equal(await run.resolve(timesArticle.replace("community", "regional")), "");
  assert.deepEqual(run.requests, [timesFeed]);
  assert.equal(run.charges, 1);
  assert.equal(run.articles, 0);
});

test("The Times rejects ambiguous exact matches and a cover shared with another story", async () => {
  for (const second of [
    timesCard({ imageCid: otherCid, key: "conflict" }),
    timesCard({ uri: timesOtherArticle + timesTracking, key: "shared" }),
  ]) {
    const run = timesRun([timesCard(), second]);
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, [timesFeed]);
    assert.equal(run.articles, 0);
  }
});
