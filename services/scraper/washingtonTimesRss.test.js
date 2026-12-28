const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const feed = "https://www.washingtontimes.com/rss/headlines/news/politics/";
const article = "https://www.washingtontimes.com/news/2026/dec/8/example-moss-survey/";
const otherArticle = "https://www.washingtontimes.com/news/2026/dec/28/example-fern-survey/";
const image = "https://twt-thumbs.washtimes.com/media/image/2026/12/08/Moss_s1440x960.jpg?0123456789abcdef0123456789abcdef01234567";
const otherImage = image.replace("Moss", "Fern");
const tag = (name, url) => `<${name}><![CDATA[${url}]]></${name}>`;
const media = (url = image, width = 1440, height = 960, medium = "image") =>
  `<media:content url="${url}" medium="${medium}" height="${height}" width="${width}"></media:content>`;
const enclosure = (url = image, type = "image/jpeg") => `<enclosure url="${url}" length="150000" type="${type}"></enclosure>`;
const item = ({ url = article, photo = image, links = tag("link", url), guid = tag("guid", url),
  mediaTags = media(photo), enclosures = enclosure(photo) } = {}) => `<item>${links}${guid}${mediaTags}${enclosures}</item>`;

function setup({ items = item(), budget = 2, status = 200 } = {}) {
  const requests = [];
  let charges = 0;
  let articleRequests = 0;
  const xml = `<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel>${items}</channel></rss>`;
  const options = {
    publisherOnly: true,
    allowRssFallback: false,
    maxTransientRetries: 0,
    takePublisherRequest: () => {
      if (charges >= budget) return false;
      charges++;
      return true;
    },
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (url, request) => {
      requests.push(url);
      assert.equal(request.redirect, "manual");
      return new Response(xml, { status, headers: { "content-type": "application/rss+xml" } });
    },
    fetchArticleImageImpl: async () => { articleRequests++; return ""; },
  };
  return {
    requests,
    get charges() { return charges; },
    get articleRequests() { return articleRequests; },
    resolve: (url = article, sub = "politics") => imageSource({ url, sub }, options),
  };
}

async function assertMiss(options) {
  const run = setup(options);
  assert.equal(await run.resolve(), "");
  assert.equal(await run.resolve(), "");
  assert.deepEqual(run.requests, options.budget === 0 ? [] : [feed]);
  assert.equal(run.charges, run.requests.length);
  assert.equal(run.articleRequests, 0);
}

test("Washington Times matches exact dated Politics stories and caches the feed across cards", async () => {
  const run = setup({ items: item() + item({ url: otherArticle, photo: otherImage }) });
  assert.equal(await run.resolve(article + "?utm_source=fixture"), image);
  assert.equal(await run.resolve(otherArticle), otherImage);
  assert.equal(await run.resolve(article.replace("moss", "lichen")), "");
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
  assert.equal(run.articleRequests, 0);

  const otherFeed = setup();
  assert.equal(await otherFeed.resolve(article, "news"), "");
  assert.equal(await otherFeed.resolve(article, "worldnews"), "");
  assert.deepEqual(otherFeed.requests, []);
});

test("Washington Times requires a single link and matching GUID in a unique item", async () => {
  for (const url of [article.replace("https:", "http:"), article.replace("www.", ""),
    article.replace(".com", ".com.example"), article.replace("/news/", "/sports/"),
    article.replace("/dec/", "/12/"), article.replace("/8/", "/18/")]) {
    await assertMiss({ items: item({ url }) });
  }
  for (const items of [item({ links: "" }), item({ guid: "" }),
    item({ links: tag("link", article) + tag("link", otherArticle) }),
    item({ guid: tag("guid", otherArticle) }), item({ guid: tag("guid", article) + tag("guid", article) }),
    item() + item({ url: article + "?utm_source=duplicate", photo: otherImage }),
  ]) {
    await assertMiss({ items });
  }
});

test("Washington Times requires one identical JPEG enclosure and correctly sized image", async () => {
  for (const changes of [{ mediaTags: "" }, { enclosures: "" }, { mediaTags: media() + media() },
    { enclosures: enclosure() + enclosure() }, { enclosures: enclosure(otherImage) },
    { enclosures: enclosure(image, "image/png") }, { mediaTags: media(image, 960, 1440) },
    { mediaTags: media(image, 1440, 960, "video") }]) {
    await assertMiss({ items: item(changes) });
  }
  for (const photo of [image.replace("https:", "http:"), image.replace("washtimes.com", "washtimes.com.example"),
    image.replace("/media/image/", "/image/"), image.replace("1440x960", "300x200"), image.replace(/\?.*$/, ""),
    image.slice(0, -1), image + "g", image + "#fragment"]) {
    await assertMiss({ items: item({ photo }) });
  }
});

test("Washington Times caches feed failures and respects the publisher budget", async () => {
  for (const options of [{ items: "" }, { status: 403 }, { status: 429 }, { budget: 0 }]) {
    await assertMiss(options);
  }
});
