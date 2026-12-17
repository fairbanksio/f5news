const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const article = "https://www.sfgate.com/news/article/example-123.php";
const rss = "https://www.sfgate.com/rss/feed/Top-News-Stories-595.php";
const social = "https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=sfgate.com&filter=posts_no_replies&limit=50";
const did = "did:plc:rgjellvwttc64uxvvssqdxjf";
const thumb = "https://cdn.bsky.app/img/feed_thumbnail/plain/" + did + "/bafytest";
const item = `<item><title><![CDATA[Example headline]]></title><link><![CDATA[${article}]]></link>
  <guid isPermaLink="false">article123</guid><description><![CDATA[ <p>Example summary.</p> ]]></description>
  <pubDate>Wed, 16 Dec 2026 17:28:51 UT</pubDate></item>`;
const card = () => ({
  post: {
    author: { handle: "sfgate.com", did },
    record: {
      createdAt: "2026-12-16T19:30:00Z",
      embed: { external: { uri: "https://bit.ly/abc123", thumb: { ref: { $link: "bafytest" } } } },
    },
    embed: {
      $type: "app.bsky.embed.external#view",
      external: { title: "Example headline", description: "Example summary.", uri: "https://bit.ly/abc123", thumb },
    },
  },
});

function setup({ items = item, feed = [card()], budget = 2, status = 200, location = article, redirectStatus = 301 } = {}) {
  const requests = [];
  const options = {
    publisherOnly: true, takePublisherRequest: () => requests.length < budget,
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (url, request) => {
      requests.push(url);
      assert.equal(request.redirect, "manual");
      if (url === "https://bit.ly/abc123") {
        assert.equal(request.method, "HEAD");
        return { status: redirectStatus, headers: new Headers({ location }) };
      }
      const json = url === social;
      return {
        ok: status === 200, status, headers: new Headers({ "content-type": json ? "application/json" : "text/xml" }),
        text: async () => json ? JSON.stringify({ feed }) : `<rss><channel>${items}</channel></rss>`,
      };
    },
  };
  return { requests, resolve: url => imageSource({ sub: "politics", url }, options) };
}

test("SFGate reuses two budgeted feeds and never follows shortened links", async () => {
  const { requests, resolve } = setup();
  assert.equal(await resolve(article + "?ref=share"), thumb);
  assert.equal(await resolve(article), thumb);
  assert.equal(await resolve(article.replace("example", "other")), "");
  assert.deepEqual(requests, [rss, social]);
});

test("SFGate stops on RSS misses, ambiguous stories, failures and exhausted budgets", async () => {
  for (const options of [
    { items: item.replace("article123", "article987") },
    { items: item + item.replace("123.php", "456.php").replace("article123", "article456") },
    { items: item.replace("Example summary.", "") },
    { budget: 1 }, { status: 403 },
  ]) {
    const { requests, resolve } = setup(options);
    assert.equal(await resolve(article), "");
    assert.deepEqual(requests, [rss]);
  }
});

test("SFGate rejects ambiguous, unrelated, stale and untrusted social cards", async () => {
  for (const change of [
    x => { x.reason = {}; },
    x => { x.post.author.did = "did:plc:other"; },
    x => { x.post.author.handle = "other.example"; },
    x => { x.post.record.createdAt = "2026-12-01T19:30:00Z"; },
    x => { x.post.embed.$type = "app.bsky.embed.video#view"; },
    x => { x.post.embed.external.title = "Example headline changed"; },
    x => { x.post.embed.external.description = "Different story."; },
    x => { x.post.embed.external.uri = article.replace("123", "456"); },
    x => { x.post.embed.external.thumb = thumb.replace("cdn.bsky.app", "cdn.bsky.app.example"); },
    x => { x.post.embed.external.thumb = thumb.replace("bafytest", "bafyother"); },
    x => { x.post.embed.external.thumb = thumb + "/../other"; },
  ]) {
    const entry = card();
    change(entry);
    assert.equal(await setup({ feed: [entry] }).resolve(article), "");
  }
  assert.equal(await setup({ feed: [card(), card()] }).resolve(article), "");
});

test("SFGate verifies edited headlines against the exact destination and caches the result", async () => {
  const items = item.replace("Example headline", "Revised headline");
  const { requests, resolve } = setup({ items, budget: 3, location: article + "?utm_source=social" });
  assert.equal(await resolve(article), thumb);
  assert.equal(await resolve(article), thumb);
  assert.deepEqual(requests, [rss, social, "https://bit.ly/abc123"]);

  const direct = card();
  direct.post.embed.external.uri = article;
  const exact = setup({ items, feed: [direct] });
  assert.equal(await exact.resolve(article), thumb);
  assert.deepEqual(exact.requests, [rss, social]);
});

test("SFGate skips edited headlines when the link cannot prove the article within budget", async () => {
  const items = item.replace("Example headline", "Revised headline");
  const changed = card();
  changed.post.record.embed.external.uri = "https://bit.ly/other";
  for (const options of [
    { budget: 2 }, { feed: [changed] }, { feed: [card(), card()] },
    { items: items + item.replace("123.php", "456.php").replace("article123", "article456") },
  ]) {
    const { requests, resolve } = setup({ items, budget: 3, ...options });
    assert.equal(await resolve(article), "");
    assert.deepEqual(requests, [rss, social]);
  }
  for (const options of [
    { location: article.replace("123", "456") }, { location: "https://bit.ly/other" },
    { location: article.replace("sfgate.com", "sfgate.com.example") },
    { location: "" }, { redirectStatus: 200 }, { redirectStatus: 429 },
  ]) {
    const { requests, resolve } = setup({ items, budget: 3, ...options });
    assert.equal(await resolve(article), "");
    assert.deepEqual(requests, [rss, social, "https://bit.ly/abc123"]);
  }
});
