const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const feed = "https://lawandcrime.com/feed/";
const article = "https://lawandcrime.com/high-profile/example-story/";
const image = "https://am23.mediaite.com/lc/cnt/uploads/2026/09/example.jpg";
const photo = (src = image, width = 1280) =>
  `<div id="attachment_42" class="wp-caption alignnone"><img class="size-full wp-image-42" src="${src}" width="${width}" height="720" /><p class="wp-caption-text">Photo caption.</p></div>`;
const item = (html = photo(), link = article) =>
  `<item><link>${link}</link><content:encoded><![CDATA[${html}]]></content:encoded></item>`;

function setup({ content = item(), status = 200, type = "application/rss+xml", budget = 1, fail = false } = {}) {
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
      if (fail) throw new Error("Fixture feed unavailable");
      return { ok: status === 200, status, headers: new Headers({ "content-type": type }),
        body: Readable.from([`<rss xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>${content}</channel></rss>`]) };
    },
  };
  return { requests, get charges() { return charges; },
    resolve: (url = article, sub = "politics") => imageSource({ sub, url }, options) };
}

test("Law & Crime caches exact story covers within one publisher lookup", async () => {
  const run = setup();
  assert.equal(await run.resolve(article + "?source=share"), image);
  assert.equal(await run.resolve(article.replace(/\/$/, ""), "news"), image);
  assert.equal(await run.resolve(article.replace("example-story", "missing-story")), "");
  assert.equal(await run.resolve(article.replace("high-profile", "crime")), "");
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
});

test("Law & Crime accepts its trusted image shards and published image formats", async () => {
  for (const shard of [21, 22, 23, 24]) {
    for (const extension of ["jpg", "png", "webp"]) {
      const src = image.replace("am23", `am${shard}`).replace(".jpg", `.${extension}`);
      const run = setup({ content: item(photo(src, 320)) });
      assert.equal(await run.resolve(), src);
      assert.deepEqual(run.requests, [feed]);
    }
  }
});

test("Law & Crime rejects inline, unmarked and mismatched caption images", async () => {
  for (const html of [
    "<p>Article introduction.</p>" + photo(),
    photo().replace('class="wp-caption alignnone"', 'class="alignnone"'),
    photo().replace('id="attachment_42"', 'id="other"'),
    photo().replace("size-full ", ""),
    photo().replace("wp-image-42", "wp-image-123"),
    photo().replace("<img", "<span><img").replace(" /><p", " /></span><p"),
    photo(image, 140),
  ]) {
    const run = setup({ content: item(html) });
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, [feed]);
  }
});

test("Law & Crime rejects unsafe or unrelated image URLs", async () => {
  for (const src of [
    image.replace("https:", "http:"), image.replace("am23", "am20"),
    image.replace("mediaite.com", "mediaite.com.example"),
    image.replace("https://", "https://user@"), image.replace("mediaite.com/", "mediaite.com:8443/"),
    image.replace("/lc/cnt/uploads/", "/images/"), image.replace("2026/09/", "other/"),
    image.replace(".jpg", ".svg"),
  ]) {
    const run = setup({ content: item(photo(src)) });
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, [feed]);
  }
});

test("Law & Crime rejects ambiguous or mismatched feed entries", async () => {
  for (const content of [
    item() + item(), item("<p>No cover</p>") + item(),
    item().replace("</link>", `</link><link>${article}</link>`),
    item(photo(), article.replace("lawandcrime.com", "lawandcrime.com.example")),
    item(photo(), article.replace("high-profile", "crime")),
  ]) {
    const run = setup({ content });
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, [feed]);
  }
});

test("Law & Crime caches misses and restrictions without extra requests", async () => {
  for (const options of [
    { content: "" }, { status: 403 }, { status: 429 }, { type: "text/html" },
    { fail: true }, { budget: 0 },
    { content: item().replace("</item>", " ".repeat(256 * 1024) + "</item>") },
  ]) {
    const run = setup(options);
    assert.equal(await run.resolve(), "");
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, options.budget === 0 ? [] : [feed]);
    assert.equal(run.charges, options.budget === 0 ? 0 : 1);
  }
});
