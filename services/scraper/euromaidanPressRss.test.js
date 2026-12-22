const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const article = "https://euromaidanpress.com/2026/12/21/example-story/";
const feed = "https://euromaidanpress.com/feed/";
const image = "https://euromaidanpress.com/wp-content/uploads/2026/12/example.webp";
const small = image.replace(".webp", "-800x500.webp");
const markedImage = (src = small, extra = "") =>
  `<img width="800" height="500" src="${src}" class="attachment-large size-large wp-post-image" ${extra}/>`;
const item = (content = `<p>${markedImage()}</p><p>Article text</p>`, link = article) =>
  `<item><link>${link}</link><content:encoded><![CDATA[${content}]]></content:encoded></item>`;
const rss = items => `<rss xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>${items}</channel></rss>`;

function setup({ body = rss(item()), budget = 1, status = 200, type = "application/rss+xml", fail = false } = {}) {
  const requests = [];
  let charges = 0;
  let articles = 0;
  const options = {
    publisherOnly: true, allowRssFallback: false, maxTransientRetries: 0,
    takePublisherRequest: () => {
      if (charges >= budget) return false;
      charges += 1;
      return true;
    },
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (url, request) => {
      requests.push(url);
      assert.equal(url, feed);
      assert.equal(request.redirect, "manual");
      if (fail) throw new Error("Fixture feed unavailable");
      return { ok: status === 200, status, headers: new Headers({ "content-type": type }), text: async () => body };
    },
    fetchArticleImageImpl: async () => { articles += 1; return ""; },
  };
  return { requests, get charges() { return charges; }, get articles() { return articles; },
    resolve: (url = article, sub = "worldnews") => imageSource({ sub, url, title: "Example Story" }, options) };
}

async function miss(options) {
  const run = setup(options);
  assert.equal(await run.resolve(), "");
  assert.equal(await run.resolve(), "");
  assert.deepEqual(run.requests, options.budget === 0 ? [] : [feed]);
  assert.equal(run.charges, options.budget === 0 ? 0 : 1);
  assert.equal(run.articles, 0);
}

test("Euromaidan Press caches exact scheduled covers with one publisher charge", async () => {
  const run = setup();
  assert.equal(await run.resolve(), small);
  assert.equal(await run.resolve(article + "?ref=share", "politics"), small);
  assert.equal(await run.resolve(article.replace("example-story", "missing-story")), "");
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
  assert.equal(run.articles, 0);
});

test("Euromaidan Press selects the largest safe featured image srcset candidate", async () => {
  const srcset = `${small} 800w, ${image} 1600w, https://outside.example/cover.webp 2400w`;
  const run = setup({ body: rss(item(`<p>${markedImage(small, `srcset="${srcset}"`)}</p>`)) });
  assert.equal(await run.resolve(), image);
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
  assert.equal(run.articles, 0);
});

test("Euromaidan Press requires the exact RSS article link", async () => {
  for (const link of [article.replace("example-story", "different-story"), article.replace("/21/", "/20/"),
    article.replace("euromaidanpress.com", "foreign.example")]) {
    await miss({ body: rss(item(undefined, link)) });
  }
});

test("Euromaidan Press skips duplicate matches and incomplete items at the feed limit", async () => {
  await miss({ body: rss(item() + item()) });
  await miss({ body: rss(item().replace("</item>", " ".repeat(256 * 1024) + "</item>")) });
});

test("Euromaidan Press rejects unmarked inline and foreign featured images", async () => {
  for (const content of [
    `<p><img src="${image}" width="1600" /></p>`,
    `<p>Article text</p><p>${markedImage()}</p>`,
    `<p><img src="${image}" class="attachment-large size-large" /></p>`,
    ...[image.replace("https:", "http:"), image.replace("euromaidanpress.com", "foreign.example"),
      image.replace("euromaidanpress.com", "euromaidanpress.com.example"),
      image.replace("euromaidanpress.com", "user@euromaidanpress.com"),
      image.replace("euromaidanpress.com", "euromaidanpress.com:8443"),
      image.replace("/wp-content/uploads/", "/other/")].map(src => `<p>${markedImage(src)}</p>`),
  ]) {
    await miss({ body: rss(item(content)) });
  }
});

test("Euromaidan Press caches feed misses and restrictions without article fallback", async () => {
  for (const options of [{ body: rss("") }, { budget: 0 }, { status: 403 }, { status: 429 },
    { fail: true }, { type: "text/html" }, { body: "not an RSS response" }]) {
    await miss(options);
  }
});
