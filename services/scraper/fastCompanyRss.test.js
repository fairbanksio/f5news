const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const article = "https://www.fastcompany.com/12345678/example-city-project";
const feed = "https://feeds.feedburner.com/fastcompany/headlines";
const image = "https://images.fastcompany.com/image/upload/w_1280,q_auto,f_auto,fl_lossy/f_webp,q_auto,c_fit/wp-cms-2/2026/12/p-1-12345678-example-project.jpg";
const escape = value => value.replaceAll("&", "&amp;");
const media = (src = image, attrs = 'type="image/jpeg" width="1280" height="720"') =>
  `<media:content medium="image" url="${escape(src)}" ${attrs}/>`;
const enclosure = (src = image, type = "image/jpeg") =>
  `<enclosure url="${escape(src)}" type="${type}" length="12345"/>`;
const item = ({ link = article, guid = article, content = media() + enclosure() } = {}) =>
  `<item><title>Example City Project</title><link>${escape(link)}</link><guid isPermaLink="false">${escape(guid)}</guid>${content}</item>`;
const rss = items => `<?xml version="1.0"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>Example Feed</title>${items}</channel></rss>`;

function setup({ body = rss(item()), budget = 1, status = 200, type = "application/rss+xml", fail = false } = {}) {
  const requests = [];
  let articles = 0;
  const options = {
    publisherOnly: true, allowRssFallback: false,
    takePublisherRequest: () => requests.length < budget,
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (url, request) => {
      requests.push(url);
      assert.equal(url, feed);
      assert.equal(request.method || "GET", "GET");
      assert.equal(request.redirect, "manual");
      if (fail) throw new Error("Fixture feed unavailable");
      return { ok: status === 200, status, headers: new Headers({ "content-type": type }), text: async () => body };
    },
    fetchArticleImageImpl: async () => { articles += 1; return ""; },
  };
  return { requests, get articles() { return articles; },
    resolve: (url = article) => imageSource({ sub: "worldnews", url, title: "Example City Project" }, options) };
}

async function miss(options) {
  const run = setup(options);
  assert.equal(await run.resolve(), "");
  assert.equal(await run.resolve(), "");
  assert.deepEqual(run.requests, options.budget === 0 ? [] : [feed]);
  assert.equal(run.articles, 0);
}

test("Fast Company caches exact feed matches within the request budget", async () => {
  const run = setup();
  assert.equal(await run.resolve(), image);
  assert.equal(await run.resolve(article + "/?ref=example"), image);
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.articles, 0);
});

test("Fast Company accepts matching JPEG and PNG media above 320 pixels", async () => {
  for (const [extension, type] of [["jpeg", "image/jpeg"], ["png", "image/png"]]) {
    const src = image.replace(/jpg$/, extension);
    const run = setup({ body: rss(item({ content: media(src, `type="${type}" width="321"`) + enclosure(src, type) })) });
    assert.equal(await run.resolve(), src);
    assert.equal(run.articles, 0);
  }
});

test("Fast Company accepts filenames without an article ID token", async () => {
  const src = image.replace("p-1-12345678-example-project", "example-project");
  const run = setup({ body: rss(item({ content: media(src) + enclosure(src) })) });
  assert.equal(await run.resolve(), src);
  assert.equal(run.articles, 0);
});

test("Fast Company requires an exact article link and matching GUID", async () => {
  const other = article.replace("city", "housing");
  for (const body of [rss(item({ link: other })), rss(item({ guid: other })),
    rss(item({ guid: "" })), rss(item() + item()),
    rss(item().replace(`<link>${article}</link>`, "")),
    rss(item({ link: other, guid: other }))]) {
    await miss({ body });
  }
});

test("Fast Company requires one matching media image and enclosure", async () => {
  for (const content of [media(), enclosure(), media() + media() + enclosure(),
    media() + enclosure() + enclosure(), media() + enclosure(image.replace("p-1-", "p-2-")),
    media() + enclosure(image, "image/png")]) {
    await miss({ body: rss(item({ content })) });
  }
});

test("Fast Company rejects unsafe images and conflicting article ID tokens", async () => {
  for (const src of [image.replace("https:", "http:"),
    image.replace("images.fastcompany.com", "images.fastcompany.com.example"),
    image.replace("images.fastcompany.com", "user@images.fastcompany.com"),
    image.replace("images.fastcompany.com", "images.fastcompany.com:8443"),
    image.replace("/image/upload/", "/other/"),
    image.replace("12345678", "12345679"), image.replace(".jpg", ".webp"),
    image.replace(".jpg", ".png")]) {
    await miss({ body: rss(item({ content: media(src) + enclosure(src) })) });
  }
  for (const attrs of ['type="image/png" width="1280"', 'type="image/jpeg" width="320"',
    'type="image/jpeg" width="0"', 'type="image/jpeg"', 'width="1280"']) {
    await miss({ body: rss(item({ content: media(image, attrs) + enclosure() })) });
  }
});

test("Fast Company caches misses and feed failures without article fallback", async () => {
  for (const options of [{ body: rss("") }, { budget: 0 }, { status: 403 }, { status: 503 },
    { fail: true }, { type: "text/html" }, { body: "not an RSS response" }]) {
    await miss(options);
  }
});
