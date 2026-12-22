const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const article = "https://www.al.com/news/2026/12/example-council-reviews-funding.html";
const feed = "https://www.al.com/arc/outboundfeeds/rss/?outputType=xml";
const image = "https://www.al.com/resizer/v2/ABCDEFGHIJKLMNOPQRSTUVWXYZ.jpg?auth=fixture&height=1200";
const siArticle = "https://www.silive.com/politics/2026/12/example-council-reviews-funding.html";
const siFeed = "https://www.silive.com/arc/outboundfeeds/rss/?outputType=xml";
const siImage = image.replace("www.al.com", "www.silive.com");
const escape = value => value.replaceAll("&", "&amp;");
const media = (src = image, attrs = 'type="image/jpeg" width="1200" height="800"') =>
  `<media:content url="${escape(src)}" ${attrs}/>`;
const item = ({ link = article, guid = article, content = media() } = {}) =>
  `<item><title>Example Council</title><link>${escape(link)}</link><guid isPermaLink="true">${escape(guid)}</guid>${content}</item>`;
const rss = items => `<?xml version="1.0"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>Example News</title>${items}</channel></rss>`;

function setup({ body = rss(item()), budget = 1, status = 200, type = "application/rss+xml",
  articleUrl = article, feedUrl = feed } = {}) {
  const requests = [];
  let articles = 0;
  let charges = 0;
  const options = {
    publisherOnly: true, allowRssFallback: false,
    takePublisherRequest: () => {
      if (charges >= budget) return false;
      charges += 1;
      return true;
    },
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (url, request) => {
      requests.push(url);
      assert.equal(url, feedUrl);
      assert.equal(request.method || "GET", "GET");
      assert.equal(request.redirect, "manual");
      return { ok: status === 200, status, headers: new Headers({ "content-type": type }), text: async () => body };
    },
    fetchArticleImageImpl: async () => { articles += 1; return ""; },
  };
  return { requests, get articles() { return articles; }, get charges() { return charges; },
    resolve: (url = articleUrl) => imageSource({ sub: "news", url, title: "Example Council" }, options) };
}

async function miss(options) {
  const run = setup(options);
  assert.equal(await run.resolve(), "");
  assert.equal(await run.resolve(), "");
  assert.deepEqual(run.requests, options.budget === 0 ? [] : [options.feedUrl || feed]);
  assert.equal(run.charges, options.budget === 0 ? 0 : 1);
  assert.equal(run.articles, 0);
}

test("AL News caches exact matches and decodes escaped image query parameters", async () => {
  const run = setup();
  assert.equal(await run.resolve(article + "?tracking=fixture"), image);
  assert.equal(await run.resolve(), image);
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.articles, 0);
});

test("AL News accepts JPEG extensions and width above 320", async () => {
  const src = image.replace(".jpg", ".jpeg");
  const run = setup({ body: rss(item({ content: media(src, 'type="image/jpeg" width="321"') })) });
  assert.equal(await run.resolve(), src);
  assert.equal(run.articles, 0);
});

test("AL News keeps city sections distinct and accepts matching PNG images", async () => {
  const link = article.replace("/news/", "/news/huntsville/");
  const src = image.replace(".jpg", ".png");
  const content = media(src, 'type="image/png" width="1600"');
  const run = setup({ body: rss(item({ link, guid: link, content })) });
  assert.equal(await run.resolve(article), "");
  assert.equal(await run.resolve(link), src);
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.articles, 0);
});

test("AL News requires one exact link and GUID match", async () => {
  const other = article.replace("funding", "housing");
  for (const body of [rss(item({ link: other })), rss(item({ guid: other })),
    rss(item() + item()), rss(item({ content: media() + media() })),
    rss(item({ link: article.replace("/news/", "/politics/") })),
    rss(item({ guid: "" })), rss(item().replace(`<link>${article}</link>`, ""))]) {
    await miss({ body });
  }
});

test("AL News rejects unsafe images and invalid media metadata", async () => {
  for (const src of [image.replace("https:", "http:"), image.replace("www.al.com", "www.al.com.example"),
    image.replace("www.al.com", "user@www.al.com"), image.replace("www.al.com", "www.al.com:8443"),
    image.replace("/resizer/v2/", "/other/"), image.replace("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxzy"),
    image.replace("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "ABCDEFGHIJKLMNOPQRSTUVWXY"), image.replace(".jpg", ".png"),
    image.replace("auth=fixture&", ""), image.replace("height=1200", "height=320")]) {
    await miss({ body: rss(item({ content: media(src) })) });
  }
  for (const attrs of ['type="image/png" width="1200"', 'type="image/jpeg" width="320"',
    'type="image/jpeg" width="0"', 'type="image/jpeg"', 'width="1200"']) {
    await miss({ body: rss(item({ content: media(image, attrs) })) });
  }
});

test("AL News caches misses and failures without article fallback", async () => {
  for (const options of [{ body: rss("") }, { budget: 0 }, { status: 403 }, { type: "text/html" },
    { body: "not an RSS response" }]) {
    await miss(options);
  }
});

const siItem = (overrides = {}) => item({ link: siArticle, guid: siArticle, content: media(siImage), ...overrides });
const siSetup = options => setup({ articleUrl: siArticle, feedUrl: siFeed, body: rss(siItem()), ...options });
const siMiss = options => miss({ articleUrl: siArticle, feedUrl: siFeed, ...options });

test("SI Live caches exact Arc RSS matches with one budget charge", async () => {
  const run = siSetup();
  assert.equal(await run.resolve(siArticle + "?tracking=fixture"), siImage);
  assert.equal(await run.resolve(), siImage);
  assert.deepEqual(run.requests, [siFeed]);
  assert.equal(run.charges, 1);
  assert.equal(run.articles, 0);
});

test("SI Live requires exact links and GUIDs from the same publisher", async () => {
  const other = siArticle.replace("funding", "housing");
  const alArticle = siArticle.replace("www.silive.com", "www.al.com");
  for (const entry of [{ link: other }, { guid: other }, { link: alArticle }, { guid: alArticle },
    { link: siArticle.replace("/politics/", "/news/") }, { guid: "" }]) {
    await siMiss({ body: rss(siItem(entry)) });
  }
  for (const body of [rss(siItem() + siItem()), rss(siItem({ content: media(siImage) + media(siImage) })),
    rss(siItem().replace(`<link>${siArticle}</link>`, ""))]) {
    await siMiss({ body });
  }
});

test("SI Live requires signed same-host Arc images with matching types", async () => {
  const png = siImage.replace(".jpg", ".png");
  const content = media(png, 'type="image/png" width="1024"');
  assert.equal(await siSetup({ body: rss(siItem({ content })) }).resolve(), png);
  for (const src of [image, siImage.replace("www.silive.com", "silive.com"),
    siImage.replace("www.silive.com", "www.silive.com.example"), siImage.replace("https:", "http:"),
    siImage.replace("www.silive.com", "user@www.silive.com"), siImage.replace("www.silive.com", "www.silive.com:8443"),
    siImage.replace("/resizer/v2/", "/other/"), siImage.replace("auth=fixture&", ""),
    siImage.replace(".jpg", ".png"), siImage.replace("height=1200", "height=320")]) {
    await siMiss({ body: rss(siItem({ content: media(src) })) });
  }
});

test("SI Live skips article requests on RSS misses, denied budgets, and restrictions", async () => {
  for (const options of [{ body: rss("") }, { budget: 0 }, { status: 403 }, { status: 429 },
    { type: "text/html" }, { body: "not an RSS response" }]) {
    await siMiss(options);
  }
});
