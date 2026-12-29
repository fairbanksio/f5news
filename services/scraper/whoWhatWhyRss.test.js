const assert = require("node:assert/strict");
const test = require("node:test");
const { rssFixture } = require("./test-fixtures/rss.test.helpers");

const feed = "https://whowhatwhy.org/feed/";
const article = "https://whowhatwhy.org/example/local/example-story/";
const image = "https://whowhatwhy.org/wp-content/uploads/2026/12/example.jpg";
const photo = ({ src = image, width = "1024", classes = "webfeedsFeaturedVisual wp-post-image" } = {}) =>
  `<img src="${src}" width="${width}" class="${classes}" />`;
const item = (html = photo(), link = article) =>
  `<item><link>${link}</link><description><![CDATA[${html}]]></description></item>`;

const { setup, assertFeedFailures } = rssFixture({
  feed, article, items: item(), stream: true,
});

test("WhoWhatWhy caches the exact story cover within one publisher lookup", async () => {
  const run = setup({ items: item(photo({ classes: "webfeedsFeaturedVisual media-focus-point wp-post-image" })) });
  assert.equal(await run.resolve(article + "?source=share"), image);
  assert.equal(await run.resolve(article.replace(/\/$/, "")), image);
  assert.equal(await run.resolve(article.replace("example-story", "another-story")), "");
  assert.equal(await run.resolve(article.replace("/local/", "/other/")), "");
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
});

test("WhoWhatWhy accepts a qualified featured image from a single-section story", async () => {
  const url = article.replace("/local/", "/");
  const src = image.replace(".jpg", ".webp");
  const run = setup({ items: item(photo({ src, width: "320" }), url) });
  assert.equal(await run.resolve(url), src);
  assert.deepEqual(run.requests, [feed]);
});

test("WhoWhatWhy rejects duplicate or ambiguous story links", async () => {
  for (const content of [
    item() + item(),
    item("<p>No featured photo</p>") + item(),
    item() + item("<p>No featured photo</p>"),
    item().replace("</link>", `</link><link>${article}</link>`),
    item(photo(), article.replace("whowhatwhy.org", "whowhatwhy.org.example")),
  ]) {
    const run = setup({ items: content });
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, [feed]);
  }
});

test("WhoWhatWhy rejects unmarked or invalid photos in the feed description", async () => {
  for (const html of [
    "<p>Story introduction.</p>" + photo(),
    photo({ classes: "wp-post-image" }),
    photo({ classes: "webfeedsFeaturedVisual" }),
    photo({ width: "140" }),
    photo({ width: "1024px" }),
    photo({ width: "Infinity" }),
    photo({ src: image.replace("whowhatwhy.org", "whowhatwhy.org.example") }),
    photo({ src: image.replace("https:", "http:") }),
    photo({ src: image.replace("https://", "https://user@") }),
    photo({ src: image.replace("/2026/12/", "/other/") }),
    photo({ src: image.replace(".jpg", ".svg") }),
  ]) {
    const run = setup({ items: item(html) });
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, [feed]);
  }
});

test("WhoWhatWhy stays within budget when the feed is missing or restricted", () => assertFeedFailures());
