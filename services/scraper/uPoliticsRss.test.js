const assert = require("node:assert/strict");
const test = require("node:test");
const { rssFixture } = require("./test-fixtures/rss.test.helpers");

const origin = "https://upolitics.com";
const feed = origin + "/feed/";
const article = origin + "/news/example-story/";
const otherArticle = origin + "/news/example-story-update/";
const photo = origin + "/wp-content/uploads/2026/12/cover.webp";
const fallbackPhoto = origin + "/wp-content/uploads/2026/12/original.jpg";
const image = (src = photo, width = 1200) =>
  `<div style="margin: 5px;"><img src="${src}" width="${width}" height="840" /></div>`;
const description = html => `<description><![CDATA[${html}]]></description>`;
const body = html => `<content:encoded><![CDATA[${html}]]></content:encoded>`;
const item = (url = article, content = description(image()) + body(image() + "<p>Story text.</p>")) =>
  `<item><link>${url}</link>${content}</item>`;

const { setup, assertMiss } = rssFixture({
  feed, article, items: item(), sub: "news", articleImage: fallbackPhoto,
});

test("uPolitics matches a normalized exact article and shares the cached feed across subreddits", async () => {
  const run = setup();
  assert.equal(await run.resolve(), photo);
  assert.equal(await run.resolve(article.slice(0, -1) + "?utm_source=share", { sub: "politics" }), photo);
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
});

test("uPolitics accepts ordinary upload formats at the declared width threshold", async () => {
  for (const extension of ["jpg", "jpeg", "png"]) {
    const url = photo.replace("webp", extension);
    const featured = image(url, 320);
    const run = setup({ items: item(article, description(featured) + body(featured)) });
    assert.equal(await run.resolve(), url);
    assert.deepEqual(run.requests, [feed]);
  }
});

test("uPolitics rejects ambiguous or incomplete exact entries without fetching the article", async () => {
  for (const entries of [
    item() + item(),
    item().replace("</link>", `</link><link>${otherArticle}</link>`),
    item().replace("</item>", ""),
    item(article, description(image())),
    item(article, description(image()) + body(image(fallbackPhoto))),
    item(article, description(image()) + body("<p>Story text.</p>" + image())),
  ]) {
    await assertMiss({ items: entries });
  }
});

test("uPolitics rejects unsupported cover URLs and undersized declarations without fetching the article", async () => {
  for (const featured of [
    image(photo + "?size=large"),
    image(photo + "#cover"),
    image(photo.replace("upolitics.com", "upolitics.com.example")),
    image(photo.replace("https:", "http:")),
    image(photo.replace("/wp-content/uploads/", "/assets/")),
    image(photo.replace("/12/", "/13/")),
    image(photo.replace(".webp", ".svg")),
    image(photo, 319),
  ]) {
    await assertMiss({ items: item(article, description(featured) + body(featured)) });
  }
});

test("uPolitics falls back to the article when only another story appears and budget remains", async () => {
  for (const budget of [0, 1, 2]) {
    const run = setup({ items: item(otherArticle), budget });
    assert.equal(await run.resolve(), budget === 2 ? fallbackPhoto : "");
    assert.deepEqual(run.requests, [feed, article].slice(0, budget));
    assert.equal(run.charges, budget);
  }
});
