const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const article = "https://www.washingtonpost.com/politics/2026/12/17/example-story/";
const social = "https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=washingtonpost.com&limit=50&filter=posts_no_replies";
const did = "did:plc:k5nskatzhyxersjilvtnz4lh";
const cid = "bafytest";
const thumb = `https://cdn.bsky.app/img/feed_thumbnail/plain/${did}/${cid}`;
const card = () => ({
  post: {
    uri: `at://${did}/app.bsky.feed.post/fixture`,
    author: { did, handle: "washingtonpost.com" },
    record: {
      $type: "app.bsky.feed.post",
      createdAt: "2026-12-17T19:00:00Z",
      embed: {
        $type: "app.bsky.embed.external",
        external: {
          uri: article + "?utm_source=fixture", title: "Example headline", description: "Example summary.",
          thumb: { $type: "blob", ref: { $link: cid }, mimeType: "image/jpeg", size: 12345 },
        },
      },
    },
    embed: {
      $type: "app.bsky.embed.external#view",
      external: { uri: article + "?ref=fixture", title: "Example headline", description: "Example summary.", thumb },
    },
  },
});

function setup({ feed = [card()], status = 200 } = {}) {
  const requests = [];
  let articles = 0;
  const options = {
    publisherOnly: true,
    takePublisherRequest: () => requests.length === 0,
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (url, request) => {
      requests.push(url);
      assert.equal(url, social);
      assert.equal(request.redirect, "manual");
      return {
        ok: status === 200, status, headers: new Headers({ "content-type": "application/json" }),
        text: async () => JSON.stringify({ feed }),
      };
    },
    fetchArticleImageImpl: async () => { articles += 1; return ""; },
  };
  return { requests, get articles() { return articles; }, resolve: url => imageSource({ sub: "politics", url }, options) };
}

test("Washington Post shares one cached official feed and matches exact dated article paths", async () => {
  const entry = card();
  entry.post.record.embed.external.uri = article.slice(0, -1) + "?tracking=record";
  const run = setup({ feed: [entry] });
  assert.equal(await run.resolve(article + "?tracking=post"), thumb);
  assert.equal(await run.resolve(article.slice(0, -1)), thumb);
  assert.equal(await run.resolve(article.replace("example-story", "different-story")), "");
  assert.deepEqual(run.requests, [social]);
  assert.equal(run.articles, 0);
});

test("Washington Post stops after a failed official feed", async () => {
  const run = setup({ status: 403 });
  assert.equal(await run.resolve(article), "");
  assert.deepEqual(run.requests, [social]);
  assert.equal(run.articles, 0);
});

test("Washington Post rejects conflicting photos for the same exact article", async () => {
  const other = card();
  other.post.uri = `at://${did}/app.bsky.feed.post/anotherfixture`;
  other.post.record.embed.external.thumb.ref.$link = "bafyother";
  other.post.embed.external.thumb = thumb.replace(cid, "bafyother");
  const run = setup({ feed: [card(), other] });
  assert.equal(await run.resolve(article), "");
  assert.deepEqual(run.requests, [social]);
  assert.equal(run.articles, 0);
});

test("Washington Post requires a canonical article link", async () => {
  for (const link of [
    "https://wapo.st/fixture",
    article.replace("washingtonpost.com", "washingtonpost.com.example"),
    article.replace("www.washingtonpost.com", "www.washingtonpost.com@other.example"),
    article.replace("https:", "http:"),
  ]) {
    const entry = card();
    entry.post.record.embed.external.uri = link;
    entry.post.embed.external.uri = link;
    const run = setup({ feed: [entry] });
    assert.equal(await run.resolve(article), "");
    assert.equal(run.articles, 0);
  }
});

const uuid = "12345678-abcd-1234-89ab-123456789abc";
const uuidArticle = article + uuid + "_story.html";
const uuidCard = (original = uuidArticle, rendered = original) => {
  const entry = card();
  entry.post.record.embed.external.uri = original;
  entry.post.embed.external.uri = rendered;
  return entry;
};

test("Washington Post matches an exact dated UUID story path while ignoring tracking queries", async () => {
  const run = setup({ feed: [uuidCard(uuidArticle + "?source=record", uuidArticle + "?ref=rendered")] });
  assert.equal(await run.resolve(uuidArticle + "?tracking=post"), thumb);
  assert.equal(await run.resolve(uuidArticle), thumb);
  assert.equal(await run.resolve(uuidArticle.replace(uuid, "22345678-abcd-1234-89ab-123456789abc")), "");
  assert.equal(await run.resolve(article), "");
  assert.deepEqual(run.requests, [social]);
  assert.equal(run.articles, 0);
  const bare = setup();
  assert.equal(await bare.resolve(uuidArticle), "");
  assert.equal(bare.articles, 0);
});

test("Washington Post rejects malformed UUID story suffixes", async () => {
  for (const suffix of [
    uuid.replace("12345678", "1234567g") + "_story.html",
    uuid.replace("12345678", "1234567") + "_story.html",
    uuid.replaceAll("-", "") + "_story.html",
    uuid + "_story.htm", uuid + "_story.html/other",
  ]) {
    const malformed = article + suffix;
    const run = setup({ feed: [uuidCard(malformed)] });
    assert.equal(await run.resolve(uuidArticle), "");
    assert.equal(await run.resolve(malformed), "");
    assert.equal(run.articles, 0);
  }
});

test("Washington Post requires original and rendered UUID story paths to agree", async () => {
  const another = uuidArticle.replace(uuid, "22345678-abcd-1234-89ab-123456789abc");
  for (const [original, rendered] of [
    [uuidArticle, another], [another, uuidArticle],
    [uuidArticle, article], [article, uuidArticle],
  ]) {
    const run = setup({ feed: [uuidCard(original, rendered)] });
    assert.equal(await run.resolve(uuidArticle), "");
    assert.deepEqual(run.requests, [social]);
    assert.equal(run.articles, 0);
  }
});
