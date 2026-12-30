const assert = require("node:assert/strict");
const test = require("node:test");
const { rssFixture } = require("./test-fixtures/rss.test.helpers");

const origin = "https://www.themoscowtimes.com";
const feed = origin + "/rss/news";
const article = origin + "/2026/12/30/new-slug-a123456";
const feedLink = origin + "/2026/12/30/old-slug-a123456";
const otherArticle = origin + "/2026/12/30/another-story-a123457";
const imageOrigin = "https://static.themoscowtimes.com/image/og/ab/";
const photo = imageOrigin + "story.jpg";
const otherPhoto = imageOrigin + "other.webp";
const guid = '<guid isPermaLink="false">tag:themoscowtimes.com,2026:en/a123456</guid>';
const content = `<media:content url="${photo}" type="image/jpeg" medium="image" width="1200" height="630"/>`;
const thumbnail = `<media:thumbnail url="${photo}" width="1200" height="630"/>`;
const item = `<item><link>${feedLink}</link>${guid}${content}${thumbnail}</item>`;
const otherItem = item.replace(feedLink, otherArticle).replace("en/a123456", "en/a123457")
  .replaceAll(photo, otherPhoto).replace("image/jpeg", "image/webp");

const { setup, assertMiss } = rssFixture({
  feed, article, items: item, sub: "worldnews", articleImage: imageOrigin + "original.jpg", expectF5Agent: true,
});

test("The Moscow Times reuses verified dated article IDs across slugs and subreddits", async () => {
  const run = setup({ items: item + otherItem });
  assert.equal(await run.resolve(article + "?utm_source=share&utm_medium=social"), photo);
  assert.equal(await run.resolve(otherArticle, { sub: "news" }), otherPhoto);
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
});

test("The Moscow Times rejects ambiguous or malformed exact story entries without article fallback", async () => {
  for (const entries of [
    item + item.replace(feedLink, article),
    item.replace("</link>", `</link><link>${otherArticle}</link>`),
    item.replace(guid, guid.replace("en/a123456", "en/a123457")),
    item.replace(guid, guid + guid.replace("en/a123456", "en/a123457")),
    item + otherItem.replace("</item>", ""),
  ]) {
    await assertMiss({ items: entries });
  }
});

test("The Moscow Times requires agreement between one unrestricted photo and its thumbnail", async () => {
  for (const entries of [
    item.replaceAll(photo, photo.replace("static.themoscowtimes.com", "static.themoscowtimes.com.example")),
    item.replace(thumbnail, thumbnail.replace(photo, otherPhoto)),
    item.replace(thumbnail, thumbnail.replace('width="1200"', 'width="900"')),
    item.replace(content, content.replace("image/jpeg", "image/webp")),
    item.replace(content, content + content),
    item.replace(content, content.replace("url=", `url="${otherPhoto}" url=`)),
    item.replace(thumbnail, ""),
    item.replace("</item>", '<media:restriction relationship="deny" type="country">US</media:restriction></item>'),
  ]) {
    await assertMiss({ items: entries });
  }
});

test("The Moscow Times uses the bounded article fallback only on a clean RSS miss", async () => {
  const wrongDate = setup({ items: item.replace("/2026/12/30/", "/2026/12/29/") });
  assert.equal(await wrongDate.resolve(), "");
  assert.deepEqual(wrongDate.requests, [feed]);

  for (const budget of [1, 2]) {
    const run = setup({ budget, items: otherItem });
    assert.equal(await run.resolve(), budget === 2 ? imageOrigin + "original.jpg" : "");
    assert.deepEqual(run.requests, [feed, article].slice(0, budget));
    assert.equal(run.charges, budget);
  }
});
