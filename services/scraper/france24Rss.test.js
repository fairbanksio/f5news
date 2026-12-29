const assert = require("node:assert/strict");
const test = require("node:test");
const { rssFixture } = require("./test-fixtures/rss.test.helpers");

const feed = "https://www.france24.com/en/americas/rss";
const article = "https://www.france24.com/en/americas/20260101-example-story";
const photo = "https://s.france24.com/media/display/00000000-0000-4000-a000-000000000001/w:1024/p:16x9/example.jpg";
const thumbnail = (url = photo) => `<media:thumbnail url="${url}"/>`;
const enclosure = (url = photo, type = "image/jpeg") => `<enclosure url="${url}" type="${type}" length="0"/>`;
const item = (media = thumbnail() + enclosure(), url = article) => `<item><link>${url}</link>${media}</item>`;

const { setup, assertFeedFailures } = rssFixture({
  feed, article, items: item(), stream: true, expectF5Agent: true,
});

test("France 24 caches exact Americas story matches within one publisher lookup", async () => {
  const second = article.replace("example-story", "second-story");
  const secondPhoto = photo.replace("example.jpg", "second.png");
  const run = setup({ items: item() + item(thumbnail(secondPhoto) + enclosure(secondPhoto, "image/png"), second) });
  assert.equal(await run.resolve(article + "?source=share"), photo);
  assert.equal(await run.resolve(second), secondPhoto);
  assert.equal(await run.resolve(article.replace("example-story", "another-story")), "");
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
});

test("France 24 Europe caches its own section and rejects ambiguous or mismatched photos", async () => {
  const europe = article.replace("/americas/", "/europe/");
  const expectedFeed = "https://www.france24.com/en/europe/rss";
  const match = item(undefined, europe);
  for (const [content, expected] of [
    [match, photo],
    [item(), ""],
    [match + match, ""],
    [item(thumbnail() + enclosure(photo.replace("example.jpg", "other.jpg")), europe), ""],
  ]) {
    const run = setup({ items: content, feed: expectedFeed });
    assert.equal(await run.resolve(europe), expected);
    assert.equal(await run.resolve(europe + "?share=1"), expected);
    assert.deepEqual(run.requests, [expectedFeed]);
    assert.equal(run.charges, 1);
  }
});

test("France 24 rejects duplicate stories and ambiguous or inexact feed links", async () => {
  for (const content of [
    item() + item(),
    item("") + item(),
    item() + item(""),
    item().replace("</link>", `</link><link>${article}</link>`),
    item(undefined, article.replace("/americas/", "/europe/")),
    item(undefined, article.replace("www.france24.com", "www.france24.com.example")),
  ]) {
    const run = setup({ items: content });
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, [feed]);
  }
});

test("France 24 requires one agreeing thumbnail and image enclosure on the publisher image host", async () => {
  const lookalike = photo.replace("s.france24.com", "s.france24.com.example");
  const otherPath = photo.replace("/media/display/", "/other/display/");
  const small = photo.replace("w:1024", "w:140");
  for (const media of [
    thumbnail(),
    enclosure(),
    thumbnail() + thumbnail() + enclosure(),
    thumbnail() + enclosure() + enclosure(),
    thumbnail() + enclosure(photo.replace("example.jpg", "other.jpg")),
    thumbnail() + enclosure(photo, "video/mp4"),
    thumbnail(lookalike) + enclosure(lookalike),
    thumbnail(otherPath) + enclosure(otherPath),
    thumbnail(small) + enclosure(small),
  ]) {
    const run = setup({ items: item(media) });
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, [feed]);
  }
});

test("France 24 stays within budget when the feed is missing or restricted", () => assertFeedFailures());
