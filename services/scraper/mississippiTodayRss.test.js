const assert = require("node:assert/strict");
const test = require("node:test");
const { rssFixture } = require("./test-fixtures/rss.test.helpers");

const feed = "https://mississippitoday.org/feed/";
const article = "https://mississippitoday.org/2026/01/02/example-story/";
const photo = "https://cdn.mississippitoday.org/uploads/2026/01/02150100/example.jpeg";
const small = photo.replace(".jpeg", "-320x216.jpeg");
const figure = (src = photo, srcset = "", classes = "attachment-rss-image-size wp-post-image") =>
  `<figure><img src="${src}" width="640" srcset="${srcset}" class="${classes}"></figure>`;
const item = (html = figure(), url = article) =>
  `<item><link>${url}</link><content:encoded><![CDATA[${html}]]></content:encoded></item>`;

const { setup, assertMiss, assertFeedFailures } = rssFixture({
  feed, article, items: item(), stream: true, sub: "news",
});

test("Mississippi Today selects the widest trusted featured image and shares one cached request", async () => {
  const secondArticle = article.replace("example-story", "second-story");
  const secondPhoto = photo.replace("example", "second");
  const largest = photo.replace(".jpeg", "-1400x945.jpeg");
  const offsite = photo.replace("cdn.mississippitoday.org", "cdn.mississippitoday.org.example");
  const srcset = `${offsite} 2000w, ${small} 320w, ${largest} 1400w`;
  const run = setup({ items: item(figure(photo, srcset), article + "?utm_medium=rss") + item(figure(secondPhoto), secondArticle) });
  assert.equal(await run.resolve(article.slice(0, -1) + "?ref=share"), largest);
  assert.equal(await run.resolve(secondArticle), secondPhoto);
  assert.equal(await run.resolve(article.replace("example-story", "another-story")), "");
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
});

test("Mississippi Today skips unclear or unrelated RSS entries", async () => {
  for (const entries of [
    item() + item(),
    item() + item(""),
    item("") + item(),
    item().replace("</link>", `</link><link>${article}</link>`),
    item(figure(), article.replace("/01/02/", "/01/03/")),
  ]) {
    await assertMiss({ items: entries });
  }
});

test("Mississippi Today requires the leading marked image and a safe publisher upload", async () => {
  for (const html of [
    "<p>Article introduction</p>" + figure(),
    figure(photo, "", "attachment-rss-image-size"),
    figure(photo.replace("/uploads/", "/other/")),
    figure(photo.replace("https:", "http:")),
    figure(photo.replace("cdn.mississippitoday.org", "cdn.mississippitoday.org.example")),
  ]) {
    await assertMiss({ items: item(html) });
  }
});

test("Mississippi Today caches misses and stays within the shared lookup budget", () => assertFeedFailures());
