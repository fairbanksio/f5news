const assert = require("node:assert/strict");
const test = require("node:test");
const { rssFixture } = require("./test-fixtures/rss.test.helpers");

const section = "/news/world/americas/us-politics/";
const canonicalOrigin = "https://www.independent.co.uk";
const feed = canonicalOrigin + section + "rss";
const articlePath = section + "lawmakers-review-example-proposal-b1234567.html";
const canonical = canonicalOrigin + articlePath;
const article = "http://independent.co.uk" + articlePath;
const photo = "https://static.independent.co.uk/2025/04/09/08/9876543210..?width=1200&auto=webp";
const media = (url = photo, medium = "image") =>
  `<media:content url="${url.replace(/&/g, "&amp;")}" type="application/octet-stream" medium="${medium}"></media:content>`;
const item = ({ link = canonical, guid = "b1234567", markup = media() } = {}) =>
  `<item><link>${link}</link><guid isPermaLink="false">${guid}</guid>${markup}</item>`;

const { setup, assertMiss } = rssFixture({ feed, article, items: item(), stream: true });

test("The Independent reuses the official RSS photo for an exact bare HTTP article", async () => {
  const run = setup();
  assert.equal(await run.resolve(), photo);
  assert.equal(await run.resolve(article, { sub: "news" }), photo);
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
});

test("The Independent requires one RSS item with the exact canonical path and article GUID", async () => {
  for (const items of [
    "",
    item({ link: canonical.replace("example-proposal", "different-proposal") }),
    item({ link: canonical.replace("www.independent.co.uk", "www.the-independent.com") }),
    item({ guid: "b7654321" }),
    item() + item(),
    item({ markup: "" }) + item(),
  ]) await assertMiss({ items });
});

test("The Independent requires one official dated image in the matching RSS item", async () => {
  for (const markup of [
    "",
    media(photo, "video"),
    media(photo.replace("static.independent.co.uk", "static.independent.co.uk.example")),
    media(photo.replace("/2025/04/09/08/", "/illustrations/")),
    media(photo.replace("https:", "http:")),
    media(photo.replace("width=1200", "width=140")),
    media() + media(photo.replace("9876543210", "1234567890")),
  ]) await assertMiss({ items: item({ markup }) });
});

test("The Independent keeps other article URL forms on the normal article path", async () => {
  for (const url of [
    canonical,
    article.replace("http:", "https:"),
    article + "?utm_source=example",
    article + "#section",
    article.replace("/us-politics/", "/politics/"),
  ]) {
    const run = setup();
    assert.equal(await run.resolve(url), "");
    assert.deepEqual(run.requests, [url]);
    assert.equal(run.charges, 0);
  }
});
