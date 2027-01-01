const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource } = require("./imageSource");
const { rssFixture } = require("./test-fixtures/rss.test.helpers");

const feed = "https://feeds.bbci.co.uk/news/uk/rss.xml";
const article = "https://www.bbc.co.uk/news/articles/c0example0001";
const articleImage = "https://ichef.bbci.co.uk/images/ic/1024x576/p0000000.jpg";
const photo = "https://ichef.bbci.co.uk/ace/standard/240/cpsprodpb/1a2b/live/12345678-1234-4321-abcd-123456789abc.jpg";
const largerPhoto = photo.replace("/240/", "/1024/");
const preview = "https://external-preview.redd.it/example.jpg?width=140&height=78";
const tracking = "?at_medium=RSS&amp;at_campaign=rss";

const media = (url = photo, width = 240, height = 135) =>
  `<media:thumbnail width="${width}" height="${height}" url="${url}" />`;
const item = ({ link = article + tracking, guid = article + "#0", images = media() } = {}) =>
  `<item><title>Example story</title><link>${link}</link><guid isPermaLink="false">${guid}</guid>${images}</item>`;

const { setup } = rssFixture({ feed, article, items: item(), sub: "worldnews", articleImage, budget: 2, stream: true });

test("BBC UK RSS returns the larger version of the exact story photo and reuses the feed", async () => {
  for (const height of [134, 135]) {
    const run = setup({ items: item({ images: media(photo, 240, height) }) });
    assert.equal(await run.resolve(article, { thumbnail: preview }), largerPhoto);
    assert.equal(await run.resolve(article, { thumbnail: preview, sub: "news" }), largerPhoto);
    assert.deepEqual(run.requests, [feed]);
    assert.equal(run.charges, 1);
  }
});

test("BBC UK RSS misses and ambiguous or invalid matches use the article within the same budget", async () => {
  for (const [reason, items] of [
    ["empty feed", ""],
    ["different article", item().replaceAll("c0example0001", "c0example0002")],
    ["different tracking", item({ link: article + "?at_medium=RSS" })],
    ["different GUID", item({ guid: article + "#1" })],
    ["duplicate story", item() + item()],
    ["different image host", item({ images: media(photo.replace("ichef.bbci.co.uk", "example.com")) })],
    ["wrong dimensions", item({ images: media(photo, 240, 100) })],
    ["multiple thumbnails", item({ images: media() + media() })],
  ]) {
    const run = setup({ items });
    assert.equal(await run.resolve(article, { thumbnail: preview }), articleImage, reason);
    assert.deepEqual(run.requests, [feed, article], reason);
    assert.equal(run.charges, 2, reason);
  }
});

test("BBC UK RSS stops after an access restriction", async () => {
  for (const status of [403, 429]) {
    let charges = 0;
    const requests = [];
    const result = await imageSource({ url: article, sub: "worldnews", thumbnail: preview }, {
      publisherOnly: true, allowRssFallback: false, maxTransientRetries: 0,
      takePublisherRequest: () => ++charges <= 2,
      resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchImpl: async (url, request) => {
        requests.push({ url, redirect: request.redirect });
        return new Response("Access denied", { status, headers: { "retry-after": "60" } });
      },
    });
    assert.equal(result, "");
    assert.deepEqual(requests, [{ url: feed, redirect: "manual" }]);
    assert.equal(charges, 1);
  }
});

test("BBC UK retries and BBC .com use the article directly", async () => {
  const thumbnailQualityCheckedAt = new Date(Date.now() - 2 * 60 * 60 * 1000);
  for (const post of [{ thumbnailQualityCheckedAt }, { thumbnailPreviewSince: thumbnailQualityCheckedAt }]) {
    const retry = setup();
    assert.equal(await retry.resolve(article, { thumbnail: preview, ...post }), articleImage);
    assert.deepEqual(retry.requests, [article]);
    assert.equal(retry.charges, 1);
  }
  const globalArticle = article.replace("www.bbc.co.uk", "www.bbc.com");
  const globalFixture = rssFixture({ feed, article: globalArticle, items: item(), articleImage });
  const run = globalFixture.setup();
  assert.equal(await run.resolve(globalArticle, { thumbnail: preview }), articleImage);
  assert.deepEqual(run.requests, [globalArticle]);
  assert.equal(run.charges, 1);
});
