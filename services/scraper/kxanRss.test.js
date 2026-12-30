const assert = require("node:assert/strict");
const test = require("node:test");
const { rssFixture } = require("./test-fixtures/rss.test.helpers");

const origin = "https://www.kxan.com";
const feed = origin + "/investigations/feed/";
const article = origin + "/investigations/example-story/";
const otherArticle = origin + "/investigations/example-story-update/";
const photo = origin + "/wp-content/uploads/sites/40/2026/12/cover.png?w=900";
const original = origin + "/wp-content/uploads/sites/40/2026/12/original.jpg";
const enclosure = (url = photo, type = "image/png") =>
  `<enclosure url="${url}" type="${type}" length="317156" />`;
const item = (media = enclosure(), url = article) => `<item><link>${url}</link>${media}</item>`;

const { setup, assertMiss } = rssFixture({
  feed, article, items: item(), sub: "politics", articleImage: original,
});

test("KXAN caches exact Investigations article matches across subreddits", async () => {
  const otherPhoto = photo.replace("cover.png?w=900", "other.jpg?w=320");
  const run = setup({ items: item() + item(enclosure(otherPhoto, "image/jpeg"), otherArticle) });
  assert.equal(await run.resolve(article.slice(0, -1) + "?utm_source=share"), photo);
  assert.equal(await run.resolve(otherArticle, { sub: "news" }), otherPhoto);
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
});

test("KXAN rejects ambiguous, incomplete, or missing enclosures for an exact article", async () => {
  for (const entries of [
    item() + item("", article + "?utm_source=duplicate"),
    item("", article + "?utm_source=duplicate") + item(),
    item().replace("</link>", `</link><link>${otherArticle}</link>`),
    item(enclosure() + enclosure()),
    item(enclosure().replace('length="317156"', 'length="0"')),
    item(enclosure().replace('length="317156"', 'type="image/png"')),
    item(enclosure().replace(" />", ">")),
    item() + item().replace("</item>", ""),
    item(""),
  ]) {
    await assertMiss({ items: entries });
  }
});

test("KXAN accepts only the publisher's dated image uploads at a usable width", async () => {
  for (const media of [
    enclosure(photo, "image/jpeg"),
    enclosure(photo.replace("www.kxan.com", "www.kxan.com.example")),
    enclosure(photo.replace("https:", "http:")),
    enclosure(photo.replace("/sites/40/", "/sites/41/")),
    enclosure(photo.replace("/12/", "/13/")),
    enclosure(photo.replace("w=900", "w=319")),
    enclosure(photo + "&amp;other=1"),
    enclosure(photo + "#cover"),
  ]) {
    await assertMiss({ items: item(media) });
  }
});

test("KXAN falls back to article metadata on a bounded valid miss", async () => {
  for (const budget of [0, 1, 2]) {
    const run = setup({ budget, items: item(enclosure(), otherArticle) });
    assert.equal(await run.resolve(), budget === 2 ? original : "");
    assert.deepEqual(run.requests, [feed, article].slice(0, budget));
    assert.equal(run.charges, budget);
  }
});
