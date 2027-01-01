const assert = require("node:assert/strict");
const test = require("node:test");
const { rssFixture } = require("./test-fixtures/rss.test.helpers");

const origin = "https://www.investing.com";
const feed = origin + "/rss/news_25.rss";
const article = origin + "/news/stock-market-news/example-earnings-update-1234567";
const other = origin + "/news/stock-market-news/another-company-files-93CH-1234568";
const imageOrigin = "https://content-media.investing.com";
const cover = imageOrigin + "/trkd-images/example-wire_L.jpg";
const otherCover = imageOrigin + "/news/another-wire_M.jpg";
const articleImage = imageOrigin + "/news/example-article.jpg";
const enclosure = (url = cover, type = "image/jpeg") =>
  `<enclosure url="${url}" length="23517" type="${type}" />`;
const item = (link = article, media = enclosure()) => `<item><link>${link}</link>${media}</item>`;

const { setup, assertMiss } = rssFixture({ feed, article, articleImage, items: item(), sub: "worldnews" });

test("Investing.com caches exact stock-market matches for both official image paths", async () => {
  const run = setup({ items: item() + item(other, enclosure(otherCover)) });
  assert.equal(await run.resolve(), cover);
  assert.equal(await run.resolve(other, { sub: "news" }), otherCover);
  assert.equal(await run.resolve(), cover);
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
});

test("Investing.com rejects ambiguous or invalid exact entries without article fallback", async () => {
  for (const items of [
    "",
    item() + item(article, ""),
    item().replace("</link>", `</link><link>${other}</link>`),
    item() + item(other).replace("</item>", ""),
    item(article, ""),
    item(article, enclosure() + enclosure(otherCover)),
    item(article, enclosure(cover, "image/png")),
    item(article, enclosure(cover.replace("content-media.investing.com", "content-media.investing.com.example"))),
    item(article, enclosure(cover.replace("/trkd-images/", "/unverified/"))),
  ]) await assertMiss({ items });
});

test("Investing.com falls back only for an absent exact story with enough requests", async () => {
  for (const link of [article.replace("1234567", "1234569"), article.replace("example-earnings-update", "different-story")]) {
    for (const budget of [1, 2]) {
      const run = setup({ budget, items: item(link, enclosure(otherCover)) });
      assert.equal(await run.resolve(), budget === 2 ? articleImage : "");
      assert.deepEqual(run.requests, [feed, article].slice(0, budget));
      assert.equal(run.charges, budget);
    }
  }
});
