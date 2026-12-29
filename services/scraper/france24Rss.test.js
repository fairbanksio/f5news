const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const feed = "https://www.france24.com/en/americas/rss";
const article = "https://www.france24.com/en/americas/20260101-example-story";
const photo = "https://s.france24.com/media/display/00000000-0000-4000-a000-000000000001/w:1024/p:16x9/example.jpg";
const thumbnail = (url = photo) => `<media:thumbnail url="${url}"/>`;
const enclosure = (url = photo, type = "image/jpeg") => `<enclosure url="${url}" type="${type}" length="0"/>`;
const item = (media = thumbnail() + enclosure(), url = article) => `<item><link>${url}</link>${media}</item>`;

function setup({ content = item(), status = 200, budget = 1, expectedFeed = feed } = {}) {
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
      assert.equal(url, expectedFeed);
      assert.match(request.headers["User-Agent"], /^F5News\//);
      assert.equal(request.redirect, "manual");
      return { ok: status === 200, status, headers: new Headers({ "content-type": "application/rss+xml" }),
        body: Readable.from([`<rss xmlns:media="http://search.yahoo.com/mrss/"><channel>${content}</channel></rss>`]) };
    },
  };
  return { requests, get charges() { return charges; },
    resolve: (url = article) => imageSource({ sub: "politics", url }, options) };
}

test("France 24 caches exact Americas story matches within one publisher lookup", async () => {
  const second = article.replace("example-story", "second-story");
  const secondPhoto = photo.replace("example.jpg", "second.png");
  const run = setup({ content: item() + item(thumbnail(secondPhoto) + enclosure(secondPhoto, "image/png"), second) });
  assert.equal(await run.resolve(article + "?source=share"), photo);
  assert.equal(await run.resolve(second), secondPhoto);
  assert.equal(await run.resolve(article.replace("example-story", "another-story")), "");
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
});

test("France 24 Europe caches its own section and rejects ambiguous or mismatched photos", async () => {
  const europe = article.replace("/americas/", "/europe/");
  const expectedFeed = "https://www.france24.com/en/europe/rss";
  const match = item(undefined, europe);
  for (const [content, expected] of [
    [match, photo],
    [item(), ""],
    [match + match, ""],
    [item(thumbnail() + enclosure(photo.replace("example.jpg", "other.jpg")), europe), ""],
  ]) {
    const run = setup({ content, expectedFeed });
    assert.equal(await run.resolve(europe), expected);
    assert.equal(await run.resolve(europe + "?share=1"), expected);
    assert.deepEqual(run.requests, [expectedFeed]);
    assert.equal(run.charges, 1);
  }
});

test("France 24 rejects duplicate stories and ambiguous or inexact feed links", async () => {
  for (const content of [
    item() + item(),
    item("") + item(),
    item() + item(""),
    item().replace("</link>", `</link><link>${article}</link>`),
    item(undefined, article.replace("/americas/", "/europe/")),
    item(undefined, article.replace("www.france24.com", "www.france24.com.example")),
  ]) {
    const run = setup({ content });
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, [feed]);
  }
});

test("France 24 requires one agreeing thumbnail and image enclosure on the publisher image host", async () => {
  const lookalike = photo.replace("s.france24.com", "s.france24.com.example");
  const otherPath = photo.replace("/media/display/", "/other/display/");
  const small = photo.replace("w:1024", "w:140");
  for (const media of [
    thumbnail(),
    enclosure(),
    thumbnail() + thumbnail() + enclosure(),
    thumbnail() + enclosure() + enclosure(),
    thumbnail() + enclosure(photo.replace("example.jpg", "other.jpg")),
    thumbnail() + enclosure(photo, "video/mp4"),
    thumbnail(lookalike) + enclosure(lookalike),
    thumbnail(otherPath) + enclosure(otherPath),
    thumbnail(small) + enclosure(small),
  ]) {
    const run = setup({ content: item(media) });
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, [feed]);
  }
});

test("France 24 stays within budget when the feed is missing or restricted", async () => {
  for (const options of [{ content: "" }, { status: 403 }, { status: 429 }, { budget: 0 }]) {
    const run = setup(options);
    assert.equal(await run.resolve(), "");
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, options.budget === 0 ? [] : [feed]);
    assert.equal(run.charges, options.budget === 0 ? 0 : 1);
  }
});
