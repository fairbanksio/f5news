const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const feed = "https://whowhatwhy.org/feed/";
const article = "https://whowhatwhy.org/example/local/example-story/";
const image = "https://whowhatwhy.org/wp-content/uploads/2026/12/example.jpg";
const photo = ({ src = image, width = "1024", classes = "webfeedsFeaturedVisual wp-post-image" } = {}) =>
  `<img src="${src}" width="${width}" class="${classes}" />`;
const item = (html = photo(), link = article) =>
  `<item><link>${link}</link><description><![CDATA[${html}]]></description></item>`;

function setup({ content = item(), status = 200, budget = 1 } = {}) {
  const requests = [];
  let charges = 0;
  const options = {
    publisherOnly: true, allowRssFallback: false, maxTransientRetries: 0,
    takePublisherRequest: () => {
      if (charges >= budget) return false;
      charges += 1;
      return true;
    },
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchArticleImageImpl: async url => { requests.push(url); return ""; },
    fetchImpl: async (url, request) => {
      requests.push(url);
      assert.equal(url, feed);
      assert.equal(request.redirect, "manual");
      return { ok: status === 200, status, headers: new Headers({ "content-type": "application/rss+xml" }),
        body: Readable.from([`<rss><channel>${content}</channel></rss>`]) };
    },
  };
  return { requests, get charges() { return charges; },
    resolve: (url = article) => imageSource({ sub: "politics", url }, options) };
}

test("WhoWhatWhy caches the exact story cover within one publisher lookup", async () => {
  const run = setup({ content: item(photo({ classes: "webfeedsFeaturedVisual media-focus-point wp-post-image" })) });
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
  const run = setup({ content: item(photo({ src, width: "320" }), url) });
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
    const run = setup({ content });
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
    const run = setup({ content: item(html) });
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, [feed]);
  }
});

test("WhoWhatWhy stays within budget when the feed is missing or restricted", async () => {
  for (const options of [{ content: "" }, { status: 403 }, { status: 429 }, { budget: 0 }]) {
    const run = setup(options);
    assert.equal(await run.resolve(), "");
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, options.budget === 0 ? [] : [feed]);
    assert.equal(run.charges, options.budget === 0 ? 0 : 1);
  }
});
