const assert = require("node:assert/strict");
const test = require("node:test");
const { rssFixture } = require("./test-fixtures/rss.test.helpers");
const { imageSource } = require("./imageSource");

const origin = "https://elpasomatters.org";
const feed = origin + "/feed/";
const article = origin + "/2026/12/29/example-story/";
const olderArticle = origin + "/2026/12/28/older-story/";
const photoPath = "/wp-content/uploads/2026/12/cover.png";
const photo = origin + photoPath;
const proxy = "https://i0.wp.com/elpasomatters.org" + photoPath;
const figure = (src = proxy + "?fit=1024%2C683&amp;ssl=1") =>
  `<figure><img src="${src}" width="1024" class="attachment-rss-image-size wp-post-image" srcset="${proxy}?w=1200 1200w"></figure>`;
const featuredImage = html => `<content:encoded><![CDATA[${html}]]></content:encoded>`;
const item = (url = article, html = figure()) => `<item><link>${url}</link>${featuredImage(html)}</item>`;
const rss = (items = item()) =>
  `<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>${items}</channel></rss>`;

const { setup } = rssFixture({
  feed, article: olderArticle, items: item(), sub: "news", articleImage: photo,
});

test("El Paso Matters resolves the exact story to the original on the publisher host and caches it across feeds", async () => {
  const run = setup({ budget: 1 });
  assert.equal(await run.resolve(article), photo);
  assert.equal(await run.resolve(article.slice(0, -1) + "?utm_source=share", { sub: "politics" }), photo);
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
});

test("El Paso Matters rejects ambiguous entries and unsafe or incidental media", async () => {
  const content = [
    item() + item(article, "<p>Article introduction.</p>"),
    item(article, "<p>Article introduction.</p>") + item(),
    item().replace("</link>", `</link><link>${olderArticle}</link>`),
    item().replace("<link>", `<link rel="alternate">${olderArticle}</link><link>`),
    item().replace("</item>", featuredImage("<p>Conflicting body.</p>") + "</item>"),
    item(article, "<p>Article introduction.</p>" + figure()),
    item(article, figure().replace("wp-post-image", "site-logo")),
    item(article, figure(proxy.replace("i0.wp.com/", "i0.wp.com:8443/"))),
    item(article, figure(proxy.replace("i0.wp.com/", "i0.wp.com.example/"))),
    item(article, figure(proxy.replace("https:", "http:"))),
    item(article, figure(proxy.replace("https://", "https://username@"))),
    item(article, figure(proxy.replace("/elpasomatters.org/", "/example.org/"))),
    item(article, figure(proxy.replace("/2026/12/", "/2026/13/"))),
    item(article, figure(proxy.replace(".png", ".svg"))),
    item(article, figure(proxy + "#other")),
  ];
  for (const entry of content) {
    const run = setup({ items: entry, budget: 2 });
    assert.equal(await run.resolve(article), "", entry);
    assert.deepEqual(run.requests, [feed]);
  }
});

test("El Paso Matters preserves article metadata for a story absent from a valid feed when budget remains", async () => {
  for (const budget of [0, 1, 2]) {
    const run = setup({ budget });
    assert.equal(await run.resolve(olderArticle), budget === 2 ? photo : "");
    assert.deepEqual(run.requests, [feed, olderArticle].slice(0, budget));
    assert.equal(run.charges, budget);
  }
});

test("El Paso Matters makes no article request after a blocked, unexpected or incomplete RSS response", async () => {
  for (const options of [
    { status: 403 },
    { status: 429 },
    { status: 503 },
    { type: "text/html" },
    { body: rss().replace("</channel></rss>", "") },
  ]) {
    const requests = [];
    const resolve = url => imageSource({ url, sub: "news" }, {
      publisherOnly: true, maxTransientRetries: 0, takePublisherRequest: () => true,
      resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchImpl,
    });
    async function fetchImpl(url) {
      requests.push(url);
      return new Response(options.body || rss(), {
        status: options.status || 200, headers: { "content-type": options.type || "application/rss+xml" },
      });
    }
    assert.equal(await resolve(article), "");
    assert.equal(await resolve(olderArticle), "");
    assert.deepEqual(requests, [feed]);
  }
});
