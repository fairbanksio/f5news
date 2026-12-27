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
const imageUrl = value => `https://cdn.bsky.app/img/feed_fullsize/plain/${did}/${value}`;

function card({ uri = article, visible = "", imageCid = cid, key = "fixture" } = {}) {
  const lead = "🌳 Café hosts a neighborhood meeting.\n\n";
  const link = visible || uri;
  return { post: {
    uri: `at://${did}/app.bsky.feed.post/${key}`,
    author: { did, handle },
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
    embed: { $type: "app.bsky.embed.images#view", images: [{ fullsize: imageUrl(imageCid) }] },
  } };
}

function setup({ entries = [card()], budget = 1, status = 200 } = {}) {
  const requests = [];
  let charges = 0;
  let articles = 0;
  const options = {
    publisherOnly: true,
    allowRssFallback: false,
    maxTransientRetries: 0,
    takePublisherRequest: () => {
      if (charges >= budget) return false;
      charges += 1;
      return true;
    },
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (url, request) => {
      requests.push(url);
      assert.equal(url, feed);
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
    resolve: (url = article, sub = "news") => imageSource({ url, sub, title: "Example Cover Fixture" }, options),
  };
}

async function expectMiss(options) {
  const run = setup(options);
  assert.equal(await run.resolve(), "");
  assert.equal(await run.resolve(article, "worldnews"), "");
  assert.deepEqual(run.requests, options.budget === 0 ? [] : [feed]);
  assert.equal(run.charges, options.budget === 0 ? 0 : 1);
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

test("Times of Israel requires an original single image from the official account", async () => {
  for (const edit of [
    entry => { entry.reason = { $type: "app.bsky.feed.defs#reasonRepost" }; },
    ({ post }) => { post.record.reply = { parent: { uri: post.uri } }; },
    ({ post }) => { post.author.handle = "example.test"; },
    ({ post }) => { post.author.did = "did:plc:fixture"; },
    ({ post }) => { post.uri = "at://did:plc:fixture/app.bsky.feed.post/fixture"; },
    ({ post }) => { post.record.embed.images.push(post.record.embed.images[0]); },
    ({ post }) => { post.embed.images.push(post.embed.images[0]); },
    ({ post }) => { post.embed.images[0].fullsize = imageUrl(otherCid); },
  ]) {
    const entry = card();
    edit(entry);
    await expectMiss({ entries: [entry] });
  }
});

test("Times of Israel requires one well-formed direct link with valid UTF-8 bounds", async () => {
  await expectMiss({ entries: [card({ visible: "www.timesofisrael.com/different-story..." })] });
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
  for (const edit of [
    record => { record.facets.push(record.facets[0]); },
    record => { record.facets[0].features.push(record.facets[0].features[0]); },
    record => { record.facets[0].index.byteStart = 1; },
    record => { record.facets[0].index.byteEnd = 2; },
    record => { record.facets[0].index.byteEnd += 1; },
  ]) {
    const entry = card();
    edit(entry.post.record);
    await expectMiss({ entries: [entry] });
  }
});

test("Times of Israel uses no extra requests on a feed miss, failure or exhausted budget", async () => {
  const run = setup();
  assert.equal(await run.resolve("https://www.timesofisrael.com/liveblog_entry/other-story/"), "");
  assert.equal(run.articles, 0);
  assert.deepEqual(run.requests, []);
  for (const options of [{ entries: [] }, { status: 429 }, { budget: 0 }]) {
    await expectMiss(options);
  }
});
