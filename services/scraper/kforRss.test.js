const assert = require("node:assert/strict");
const test = require("node:test");
const { rssFixture } = require("./test-fixtures/rss.test.helpers");

const section = "https://kfor.com/news/local/";
const feed = section + "feed/";
const article = section + "example-story/";
const related = section + "example-story-update/";
const photo = "https://kfor.com/wp-content/uploads/sites/3/2026/12/cover.jpg?w=900";
const otherPhoto = photo.replace("cover.jpg", "other.jpeg");
const articleImage = photo.split("?")[0];
const item = (link, image) => `<item><link>${link}</link><enclosure url="${image}" type="image/jpeg" length="50000" /></item>`;
const { setup, assertMiss } = rssFixture({ feed, article, articleImage });

test("KFOR caches distinct local news photos by exact story path", async () => {
  const run = setup({ items: item(related, otherPhoto) + item(article, photo) });
  assert.equal(await run.resolve(article.slice(0, -1) + "?utm_source=share"), photo);
  assert.equal(await run.resolve(related, { sub: "news" }), otherPhoto);
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
});

test("KFOR rejects duplicates and photos from other sites without retrying", async () => {
  for (const items of [
    item(article, photo) + item(article, otherPhoto),
    item(article, photo.replace("kfor.com", "kfor.com.example")),
    item(article, photo.replace("/sites/3/", "/sites/40/")),
    item(article, photo.replace("w=900", "w=140")),
  ]) await assertMiss({ items });
});

test("KFOR uses the article on a clean feed miss only within budget", async () => {
  for (const budget of [1, 2]) {
    const run = setup({ items: item(related, otherPhoto), budget });
    assert.equal(await run.resolve(), budget === 2 ? articleImage : "");
    assert.deepEqual(run.requests, [feed, article].slice(0, budget));
    assert.equal(run.charges, budget);
  }
});
