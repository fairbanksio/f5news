const assert = require("node:assert/strict");
const test = require("node:test");
const { rssFixture } = require("./test-fixtures/rss.test.helpers");

const feed = "https://lawandcrime.com/feed/";
const article = "https://lawandcrime.com/high-profile/example-story/";
const image = "https://am23.mediaite.com/lc/cnt/uploads/2026/09/example.jpg";
const photo = (src = image, width = 1280) =>
  `<div id="attachment_42" class="wp-caption alignnone"><img class="size-full wp-image-42" src="${src}" width="${width}" height="720" /><p class="wp-caption-text">Photo caption.</p></div>`;
const item = (html = photo(), link = article) =>
  `<item><link>${link}</link><content:encoded><![CDATA[${html}]]></content:encoded></item>`;

const { setup, assertFeedFailures } = rssFixture({
  feed, article, items: item(), stream: true,
});

test("Law & Crime caches exact story covers within one publisher lookup", async () => {
  const run = setup();
  assert.equal(await run.resolve(article + "?source=share"), image);
  assert.equal(await run.resolve(article.replace(/\/$/, ""), { sub: "news" }), image);
  assert.equal(await run.resolve(article.replace("example-story", "missing-story")), "");
  assert.equal(await run.resolve(article.replace("high-profile", "crime")), "");
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
});

test("Law & Crime accepts its trusted image shards and published image formats", async () => {
  for (const shard of [21, 22, 23, 24]) {
    for (const extension of ["jpg", "png", "webp"]) {
      const src = image.replace("am23", `am${shard}`).replace(".jpg", `.${extension}`);
      const run = setup({ items: item(photo(src, 320)) });
      assert.equal(await run.resolve(), src);
      assert.deepEqual(run.requests, [feed]);
    }
  }
});

test("Law & Crime rejects inline, unmarked and mismatched caption images", async () => {
  for (const html of [
    "<p>Article introduction.</p>" + photo(),
    photo().replace('class="wp-caption alignnone"', 'class="alignnone"'),
    photo().replace('id="attachment_42"', 'id="other"'),
    photo().replace("size-full ", ""),
    photo().replace("wp-image-42", "wp-image-123"),
    photo().replace("<img", "<span><img").replace(" /><p", " /></span><p"),
    photo(image, 140),
  ]) {
    const run = setup({ items: item(html) });
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, [feed]);
  }
});

test("Law & Crime rejects unsafe or unrelated image URLs", async () => {
  for (const src of [
    image.replace("https:", "http:"), image.replace("am23", "am20"),
    image.replace("mediaite.com", "mediaite.com.example"),
    image.replace("https://", "https://user@"), image.replace("mediaite.com/", "mediaite.com:8443/"),
    image.replace("/lc/cnt/uploads/", "/images/"), image.replace("2026/09/", "other/"),
    image.replace(".jpg", ".svg"),
  ]) {
    const run = setup({ items: item(photo(src)) });
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, [feed]);
  }
});

test("Law & Crime rejects ambiguous or mismatched feed entries", async () => {
  for (const content of [
    item() + item(), item("<p>No cover</p>") + item(),
    item().replace("</link>", `</link><link>${article}</link>`),
    item(photo(), article.replace("lawandcrime.com", "lawandcrime.com.example")),
    item(photo(), article.replace("high-profile", "crime")),
  ]) {
    const run = setup({ items: content });
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, [feed]);
  }
});

test("Law & Crime caches misses and restrictions without extra requests", async () => {
  await assertFeedFailures([
    { feedType: "text/html" }, { fail: true },
    { items: item().replace("</item>", " ".repeat(256 * 1024) + "</item>") },
  ]);
});
