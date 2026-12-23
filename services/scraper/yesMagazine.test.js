const assert = require("node:assert/strict");
const test = require("node:test");
const { Readable } = require("node:stream");
const { imageSource } = require("./imageSource");

const slug = "example-citys-health-plan";
const url = `https://www.yesmagazine.org/opinion/2026/12/22/${slug}`;
const partner = `https://truthout.org/articles/${slug}/`;
const photo = "https://truthout.org/app/uploads/2026/12/city-hall-1200x675.jpg";
const title = "Example City’s Health Plan";
const item = `<item><title>${title}</title><link>${url}</link><content:encoded><![CDATA[<p><em>This story was co-published with</em> <a href="${partner}">Truthout</a>.</p>]]></content:encoded></item>`;
const html = `<head><link rel="canonical" href="${partner}"><meta property="og:url" content="${partner}"><meta property="og:title" content="${title}"><meta property="og:image" content="${photo}"></head>`;
function setup({ feed = item, article = html, budget = 3, status = 200 } = {}) {
  const requests = [];
  let fallbacks = 0;
  const options = {
    publisherOnly: true,
    takePublisherRequest: () => budget-- > 0,
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchArticleImageImpl: async () => { fallbacks++; return "original"; },
    fetchImpl: async (target, opts) => {
      requests.push(target);
      assert.equal(opts.redirect, "manual");
      const rss = target === "https://www.yesmagazine.org/feed";
      return { ok: status === 200, status, headers: new Headers({ "content-type": rss ? "application/rss+xml" : "text/html" }),
        body: Readable.from([rss ? feed : article]) };
    },
  };
  return { requests, options, fallbackCount: () => fallbacks,
    run: () => imageSource({ url, title: "A different submission title" }, options) };
}

test("YES! Magazine uses an explicit co-publisher link and shares cached feed and article", async () => {
  const run = setup();
  assert.equal(await run.run(), photo);
  assert.equal(await run.run(), photo);
  assert.deepEqual(run.requests, ["https://www.yesmagazine.org/feed", partner]);
  assert.equal(run.fallbackCount(), 0);
});

test("YES! Magazine respects zero and one remaining request", async () => {
  for (const budget of [0, 1]) {
    const run = setup({ budget });
    assert.equal(await run.run(), "");
    assert.equal(run.requests.length, budget);
    assert.equal(run.fallbackCount(), 0);
  }
});

test("YES! Magazine rejects ambiguous evidence and unrelated metadata", async () => {
  for (const changes of [
    { feed: item + item },
    { article: html.replace(title, "Other title") },
    { article: html.replace(`content="${partner}"`, 'content="https://truthout.org/articles/other/"') },
    { article: html.replace(photo, "https://truthout.org.evil/app/uploads/2026/12/photo.jpg") },
    { article: html.replace("</head>", `<meta property="og:url" content="${partner}"></head>`) },
    { status: 403 },
    { status: 429 },
  ]) {
    const run = setup(changes);
    assert.equal(await run.run(), "");
    assert.equal(run.fallbackCount(), 0);
  }
});

test("YES! Magazine preserves original article lookup without explicit copublishing evidence", async () => {
  for (const feed of [
    item.replace("This story was co-published with", "See also"),
    item.replace(slug + "</link>", "other-story</link>"),
    item.replace(partner, "https://truthout.org/articles/other-story/"),
    item.replaceAll("content:encoded", "description"),
  ]) {
    const run = setup({ feed });
    assert.equal(await run.run(), "original");
    assert.deepEqual(run.requests, ["https://www.yesmagazine.org/feed"]);
  }
});
