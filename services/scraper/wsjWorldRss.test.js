const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const feed = "https://feeds.content.dowjones.io/public/rss/RSSWorldNews";
const article = "https://www.wsj.com/world/example-country/example-moss-survey-0123abcd";
const otherArticle = "https://www.wsj.com/world/example-fern-survey-4567efab";
const image = "https://images.wsj.net/im-12345";
const otherImage = "https://images.wsj.net/im-67890";
const link = url => `<link>${url}</link>`;
const media = (url = image, medium = "image", type = "image/jpeg") =>
  `<media:content medium="${medium}" type="${type}" url="${url}"/>`;
const item = (links = link(article), images = media()) => `<item>${links}${images}</item>`;

function setup({ items = item(), budget = 2, status = 200 } = {}) {
  const requests = [];
  let charges = 0;
  const xml = `<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel>${items}</channel></rss>`;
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
      return new Response(xml, { status, headers: { "content-type": "application/rss+xml" } });
    },
  };
  return {
    requests,
    get charges() { return charges; },
    resolve: (url = article, sub = "politics") => imageSource({ url, sub }, options),
  };
}

async function assertMiss(options) {
  const run = setup(options);
  assert.equal(await run.resolve(), "");
  assert.equal(await run.resolve(), "");
  assert.deepEqual(run.requests, options.budget === 0 ? [] : [feed]);
  assert.equal(run.charges, run.requests.length);
}

test("WSJ World RSS matches exact article paths and caches the feed across cards", async () => {
  const run = setup({ items: item() + item(link(otherArticle + "/?source=rss"), media(otherImage)) });
  assert.equal(await run.resolve(article + "/?source=fixture"), image);
  assert.equal(await run.resolve(otherArticle, "worldnews"), otherImage);
  assert.equal(await run.resolve(article.replace("moss", "fern")), "");
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
});

test("WSJ World RSS requires one exact link in a unique item", async () => {
  for (const url of [
    article.replace("https:", "http:"),
    article.replace("www.wsj.com", "wsj.com"),
    article.replace("www.wsj.com", "www.wsj.com.example"),
    article.replace("/world/", "/politics/"),
    article.replace("-0123abcd", "-0123abc"),
    article.replace("moss", "fern"),
  ]) {
    await assertMiss({ items: item(link(url)) });
  }
  for (const items of [
    item(""), item(link(article) + link(otherArticle)),
    item() + item(link(article + "/?source=duplicate"), media(otherImage)),
    item() + item(link(article), ""),
  ]) {
    await assertMiss({ items });
  }
});

test("WSJ World RSS accepts only a single approved JPEG image", async () => {
  for (const images of [
    "", media() + media(otherImage), media(image, "video"), media(image, "image", "image/png"),
    media(image.replace("https:", "http:")), media(image.replace("images.wsj.net", "images.wsj.net.example")),
    media(image.replace("images.wsj.net", "user@images.wsj.net")), media(image + ".jpg"),
    media(image + "?width=320"), media(image + "#fragment"), media(image.replace("12345", "abc123")),
  ]) {
    await assertMiss({ items: item(link(article), images) });
  }
});

test("WSJ World RSS caches failures and respects the publisher budget", async () => {
  for (const options of [{ items: "" }, { status: 403 }, { status: 429 }, { budget: 0 }]) {
    await assertMiss(options);
  }
});
