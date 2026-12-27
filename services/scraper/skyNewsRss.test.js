const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const feed = "https://feeds.skynews.com/feeds/rss/world.xml";
const article = "https://news.sky.com/story/example-council-approves-park-12345678";
const anotherArticle = article.replace("12345678", "12345679");
const image = "https://e3.365dm.com/26/12/1920x1080/skynews-example-park_1234567.jpg";
const queriedImage = image + "?20261227033600";
const oddCheck = "2026-12-27T03:36:00-08:00";
const evenCheck = "2026-12-27T02:36:00-08:00";
const enclosure = (src = image, type = "image/jpeg") =>
  `<enclosure url="${src}" length="0" type="${type}"/>`;
const thumbnail = (src = image, width = "1920", height = "1080") =>
  `<media:thumbnail url="${src}" width="${width}" height="${height}"/>`;
const content = (src = image, type = "image/jpeg") =>
  `<media:content type="${type}" url="${src}"/>`;
const item = ({ link = article, guid = article, media = enclosure() + thumbnail() + content() } = {}) =>
  `<item><title>Example Council Approves Park</title><link>${link}</link><guid>${guid}</guid>${media}</item>`;
const rss = items => `<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel>${items}</channel></rss>`;

function setup({ items = item(), budget = 1, status = 200, feedType = "application/rss+xml" } = {}) {
  const requests = [];
  let charges = 0;
  const options = {
    publisherOnly: true,
    allowRssFallback: false,
    maxTransientRetries: 0,
    takePublisherRequest: () => {
      if (charges >= budget) return false;
      charges += 1;
      return true;
    },
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (url, request) => {
      requests.push(url);
      assert.equal(request.redirect, "manual");
      return url === feed
        ? new Response(rss(items), { status, headers: { "content-type": feedType } })
        : new Response(`<meta property="og:image" content="${image}">`, { headers: { "content-type": "text/html" } });
    },
  };
  return {
    requests,
    get charges() { return charges; },
    resolve: (url = article, thumbnailQualityCheckedAt, sub = "politics") =>
      imageSource({ url, sub, thumbnailQualityCheckedAt }, options),
  };
}

async function rssMiss(options) {
  const run = setup(options);
  assert.equal(await run.resolve(), "");
  assert.equal(await run.resolve(article, oddCheck), "");
  assert.deepEqual(run.requests, options.budget === 0 ? [] : [feed]);
  assert.equal(run.charges, options.budget === 0 ? 0 : 1);
}

test("Sky News reuses one feed across stories, subreddits and odd-hour checks", async () => {
  const anotherItem = item({ link: anotherArticle, guid: anotherArticle,
    media: enclosure(queriedImage) + thumbnail(queriedImage) + content(queriedImage) });
  const run = setup({ items: item() + anotherItem });
  assert.equal(await run.resolve(article + "?tracking=fixture"), image);
  assert.equal(await run.resolve(anotherArticle, oddCheck, "worldnews"), queriedImage);
  assert.equal(await run.resolve(article.replace("example-council", "example-board")), "");
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
});

test("Sky News uses the article on an even-hour check and honors its request cap", async () => {
  for (const budget of [0, 1]) {
    const run = setup({ budget });
    assert.equal(await run.resolve(article, evenCheck, "news"), budget ? image : "");
    assert.deepEqual(run.requests, budget ? [article] : []);
    assert.equal(run.charges, budget);
  }
});

test("Sky News requires an exact and unambiguous link and GUID", async () => {
  for (const items of [
    item({ link: anotherArticle }),
    item({ guid: anotherArticle }),
    item() + item(),
    item() + item({ guid: anotherArticle }),
    item().replace("</link>", `</link><link>${article}</link>`),
    item().replace("</link>", `</link><link rel="alternate">${article}</link>`),
    item().replace("</guid>", `</guid><guid>${article}</guid>`),
  ]) {
    await rssMiss({ items });
  }
});

test("Sky News requires one enclosure, thumbnail and content entry for the same JPEG", async () => {
  for (const media of [
    enclosure() + enclosure() + thumbnail() + content(),
    enclosure() + thumbnail() + thumbnail() + content(),
    enclosure() + thumbnail() + content() + content(),
    thumbnail() + content(),
    enclosure() + thumbnail(),
    enclosure() + content(),
    enclosure(image, "image/png") + thumbnail() + content(),
    enclosure() + thumbnail() + content(image, "image/png"),
    enclosure() + thumbnail(image, "1280", "720") + content(),
    enclosure() + thumbnail(queriedImage) + content(),
  ]) {
    await rssMiss({ items: item({ media }) });
  }
});

test("Sky News rejects unsafe or nonstandard image URLs even when metadata agrees", async () => {
  for (const src of [
    image.replace("https:", "http:"),
    image.replace("e3.365dm.com", "e3.365dm.com.example"),
    image.replace("e3.365dm.com", "user@e3.365dm.com"),
    image.replace("e3.365dm.com", "e3.365dm.com:8443"),
    image.replace("1920x1080", "1280x720"),
    image.replace("skynews-", "example-"),
    image.replace("_1234567", "_123456"),
    image.replace(".jpg", ".png"),
  ]) {
    await rssMiss({ items: item({ media: enclosure(src) + thumbnail(src) + content(src) }) });
  }
});

test("Sky News caches feed failures without making an article request", async () => {
  for (const options of [{ items: "" }, { status: 403 }, { status: 429 }, { feedType: "text/html" }, { budget: 0 }]) {
    await rssMiss(options);
  }
});
