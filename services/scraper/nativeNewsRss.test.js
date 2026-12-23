const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const feed = "https://nativenewsonline.net/feed/";
const article = "https://nativenewsonline.net/section/example-story/";
const asset = "https://i0.wp.com/nativenewsonline.net/wp-content/uploads/2026/12/example.jpg";
const src = asset + "?fit=1024%2C576&ssl=1";
const widest = asset + "?w=2048&ssl=1";
const escape = value => value.replaceAll("&", "&amp;");
const figure = ({ image = src, srcset = widest + " 2048w", classes = "wp-post-image" } = {}) =>
  `<figure><img class='${classes}' width='1024' src='${escape(image)}' srcset='${escape(srcset)}'></figure>`;
const item = (html = figure(), link = article) =>
  `<item><link>${link}</link><content:encoded><![CDATA[${html}]]></content:encoded></item>`;
function setup(content = item(), status = 200) {
  const requests = [];
  let charges = 0;
  const options = {
    publisherOnly: true, allowRssFallback: false, maxTransientRetries: 0,
    takePublisherRequest: () => ++charges === 1,
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchArticleImageImpl: async url => { requests.push(url); return ""; },
    fetchImpl: async (url, request) => {
      requests.push(url);
      assert.equal(url, feed);
      assert.equal(request.redirect, "manual");
      return { ok: status === 200, status,
        headers: new Headers({ "content-type": "application/rss+xml" }),
        body: Readable.from([`<rss xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>${content}</channel></rss>`]) };
    },
  };
  return { requests, get charges() { return charges; },
    resolve: (url = article) => imageSource({ sub: "politics", url }, options) };
}

test("Native News shares a cached exact feed match and selects the widest same-asset image", async () => {
  const run = setup();
  assert.equal(await run.resolve(article + "?source=share"), widest);
  assert.equal(await run.resolve(), widest);
  assert.equal(await run.resolve(article.replace("example-story", "another-story")), "");
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
});

test("Native News falls back to the featured src when srcset contains another asset", async () => {
  const run = setup(item(figure({ srcset: widest.replace("example.jpg", "related.jpg") + " 2048w" })));
  assert.equal(await run.resolve(), src);
  assert.deepEqual(run.requests, [feed]);
});

test("Native News rejects generic, related, unsafe and nonpublisher images", async () => {
  for (const html of [
    figure({ classes: "site-logo" }),
    "<p>Article introduction.</p>" + figure(),
    "<figure><img class='site-logo' width='1024' src='https://nativenewsonline.net/logo.png'></figure>" + figure(),
    figure({ image: src.replace("/wp-content/uploads/", "/images/"), srcset: "" }),
    figure({ image: src.replace("nativenewsonline.net/", "another.example/"), srcset: "" }),
    figure({ image: src.replace("i0.wp.com", "i0.wp.com.example"), srcset: "" }),
    figure({ image: src.replace("https:", "http:"), srcset: "" }),
    figure({ image: src.replace("https://", "https://user@"), srcset: "" }),
    figure({ image: src.replace("i0.wp.com/", "i0.wp.com:8443/"), srcset: "" }),
    figure().replace("width='1024'", "width='140'").replace(/ srcset='[^']*'/, ""),
  ]) {
    const run = setup(item(html));
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, [feed]);
  }
});

test("Native News rejects mismatched and ambiguous article entries", async () => {
  for (const content of [
    item(figure(), article.replace("/section/", "/other/")),
    item(figure(), article.replace("nativenewsonline.net", "nativenewsonline.net.example")),
    item("<p>No photo</p>") + item(),
    item() + item(figure({ image: src.replace("example.jpg", "other.jpg"), srcset: "" })),
  ]) {
    const run = setup(content);
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, [feed]);
  }
});

test("Native News feed misses and restrictions never fall back to article requests", async () => {
  for (const status of [200, 403, 429]) {
    const run = setup("", status);
    assert.equal(await run.resolve(), "");
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, [feed]);
    assert.equal(run.charges, 1);
  }
});
