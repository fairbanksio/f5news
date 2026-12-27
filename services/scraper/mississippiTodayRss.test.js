const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const feed = "https://mississippitoday.org/feed/";
const article = "https://mississippitoday.org/2026/01/02/example-story/";
const photo = "https://cdn.mississippitoday.org/uploads/2026/01/02150100/example.jpeg";
const small = photo.replace(".jpeg", "-320x216.jpeg");
const figure = (src = photo, srcset = "", classes = "attachment-rss-image-size wp-post-image") =>
  `<figure><img src="${src}" width="640" srcset="${srcset}" class="${classes}"></figure>`;
const item = (html = figure(), url = article) =>
  `<item><link>${url}</link><content:encoded><![CDATA[${html}]]></content:encoded></item>`;

function setup({ entries = item(), status = 200, budget = 1 } = {}) {
  const requests = [];
  const articleRequests = [];
  let charges = 0;
  const options = {
    publisherOnly: true, allowRssFallback: false, maxTransientRetries: 0,
    takePublisherRequest() {
      if (charges >= budget) return false;
      charges += 1;
      return true;
    },
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchArticleImageImpl: async url => { articleRequests.push(url); return ""; },
    fetchImpl: async (url, request) => {
      requests.push([url, request.redirect]);
      return { ok: status === 200, status, headers: new Headers({ "content-type": "application/rss+xml" }),
        body: Readable.from([`<rss xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>${entries}</channel></rss>`]) };
    },
  };
  return {
    resolve: (url = article) => imageSource({ sub: "news", url }, options),
    verifyRequests(expected = [[feed, "manual"]]) {
      assert.deepEqual(requests, expected);
      assert.deepEqual(articleRequests, []);
      assert.equal(charges, expected.length);
    },
  };
}

test("Mississippi Today selects the widest trusted featured image and shares one cached request", async () => {
  const secondArticle = article.replace("example-story", "second-story");
  const secondPhoto = photo.replace("example", "second");
  const largest = photo.replace(".jpeg", "-1400x945.jpeg");
  const offsite = photo.replace("cdn.mississippitoday.org", "cdn.mississippitoday.org.example");
  const srcset = `${offsite} 2000w, ${small} 320w, ${largest} 1400w`;
  const run = setup({ entries: item(figure(photo, srcset), article + "?utm_medium=rss") + item(figure(secondPhoto), secondArticle) });
  assert.equal(await run.resolve(article.slice(0, -1) + "?ref=share"), largest);
  assert.equal(await run.resolve(secondArticle), secondPhoto);
  assert.equal(await run.resolve(article.replace("example-story", "another-story")), "");
  run.verifyRequests();
});

test("Mississippi Today skips unclear or unrelated RSS entries", async () => {
  for (const entries of [
    item() + item(),
    item() + item(""),
    item("") + item(),
    item().replace("</link>", `</link><link>${article}</link>`),
    item(figure(), article.replace("/01/02/", "/01/03/")),
  ]) {
    const run = setup({ entries });
    assert.equal(await run.resolve(), "");
    run.verifyRequests();
  }
});

test("Mississippi Today requires the leading marked image and a safe publisher upload", async () => {
  for (const html of [
    "<p>Article introduction</p>" + figure(),
    figure(photo, "", "attachment-rss-image-size"),
    figure(photo.replace("/uploads/", "/other/")),
    figure(photo.replace("https:", "http:")),
    figure(photo.replace("cdn.mississippitoday.org", "cdn.mississippitoday.org.example")),
  ]) {
    const run = setup({ entries: item(html) });
    assert.equal(await run.resolve(), "");
    run.verifyRequests();
  }
});

test("Mississippi Today caches misses and stays within the shared lookup budget", async () => {
  for (const config of [{ entries: "" }, { status: 403 }, { status: 429 }, { budget: 0 }]) {
    const run = setup(config);
    assert.equal(await run.resolve(), "");
    assert.equal(await run.resolve(), "");
    run.verifyRequests(config.budget === 0 ? [] : undefined);
  }
});
