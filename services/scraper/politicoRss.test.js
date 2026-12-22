const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const feed = "https://rss.politico.com/white-house.xml";
const article = "https://www.politico.com/news/2026/12/21/sample-story-01234567";
const cover = "https://static.politico.com/ab/cd/0123456789abcdef0123456789ab/sample.jpg";
const headers = (values = {}) => ({ get: name => values[name.toLowerCase()] || null });
const media = (url = cover, thumbnail = url, type = "image/jpeg") =>
  `<media:content type="${type}" url="${url}"><media:thumbnail url="${thumbnail}" /></media:content>`;
const item = (link = article, content = media()) => `<item><link>${link}</link>${content}</item>`;
const response = content => ({
  ok: true, status: 200, headers: headers({ "content-type": "application/rss+xml" }),
  body: Readable.from([`<rss xmlns:media="http://search.yahoo.com/mrss/"><channel>${content}</channel></rss>`]),
});
const optionsFor = fetchImpl => ({
  publisherOnly: true, allowRssFallback: false, maxTransientRetries: 0,
  takePublisherRequest: () => true,
  fetchArticleImageImpl: async () => "unexpected article fallback",
  resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
  fetchImpl,
});

test("Politico scheduled covers share one cached feed request and ignore article queries", async () => {
  const requests = [];
  let charges = 0;
  const options = {
    ...optionsFor(async url => { requests.push(url); return response(item()); }),
    takePublisherRequest: () => { charges += 1; return charges <= 1; },
  };
  assert.deepEqual(await Promise.all([
    imageSource({ url: article + "?utm_source=share" }, options),
    imageSource({ url: article + "?ref=other" }, options),
  ]), [cover, cover]);
  assert.equal(await imageSource({ url: article.replace("sample-story", "different-story") }, options), "");
  assert.deepEqual(requests, [feed]);
  assert.equal(charges, 1);
});

test("Politico rejects unsafe, foreign, ambiguous, generic, and fake feed media without article fallback", async t => {
  const cases = {
    "foreign image": item(article, media("https://foreign.example/sample.jpg")),
    "unsafe image": item(article, media(cover.replace("https:", "http:"))),
    "foreign image host suffix": item(article, media(cover.replace("static.politico.com", "static.politico.com.example.org"))),
    "unsafe image credentials": item(article, media(cover.replace("https://", "https://user@"))),
    "invalid image path": item(article, media(cover.replace("0123456789abcdef0123456789ab", "01234567"))),
    "mismatched thumbnail": item(article, media(cover, cover.replace("sample.jpg", "other.jpg"))),
    "missing thumbnail": item(article, `<media:content type="image/jpeg" url="${cover}" />`),
    "wrong media type": item(article, media(cover, cover, "image/png")),
    "duplicate media": item(article, media() + media()),
    "duplicate item": item() + item(),
    "duplicate link": item(article, `<link>${article}</link>` + media()),
    "generic graphic": item(article, media(cover.replace("sample.jpg", "politico-cms-shared-graphic-1120x629.jpg"))),
    "CDATA media": item(article, `<description><![CDATA[${media()}]]></description>`),
    "CDATA item": `<description><![CDATA[${item()}]]></description>`,
    "foreign article": item(article.replace("www.politico.com", "www.politico.com.example.org")),
    "different path": item(article.replace("01234567", "01234568")),
    "missing story": "",
  };
  for (const [name, content] of Object.entries(cases)) {
    await t.test(name, async () => {
      const requests = [];
      const options = optionsFor(async url => { requests.push(url); return response(content); });
      assert.equal(await imageSource({ url: article }, options), "");
      assert.deepEqual(requests, [feed]);
    });
  }
});

test("Politico feed denial and throttling never fall back to the article", async t => {
  for (const status of [403, 429]) {
    await t.test(String(status), async () => {
      const requests = [];
      const options = optionsFor(async url => {
        requests.push(url);
        return { ok: false, status, headers: headers(), body: Readable.from([]) };
      });
      assert.equal(await imageSource({ url: article }, options), "");
      assert.deepEqual(requests, [feed]);
    });
  }
});

test("Politico denied publisher budgets make no requests", async () => {
  const requests = [];
  const options = {
    ...optionsFor(async url => { requests.push(url); return response(item()); }),
    takePublisherRequest: () => false,
  };
  assert.equal(await imageSource({ url: article }, options), "");
  assert.deepEqual(requests, []);
});
