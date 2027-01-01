const assert = require("node:assert/strict");
const test = require("node:test");
const { rssFixture } = require("./test-fixtures/rss.test.helpers");

const origin = "https://www.wzzm13.com";
const feed = origin + "/feeds/syndication/rss/news";
const storyId = "12345678-1234-4321-abcd-123456789abc";
const otherId = "12345678-1234-4321-abcd-123456789abd";
const photoId = "87654321-4321-1234-abcd-abcdef012345";
const otherPhotoId = "87654321-4321-1234-abcd-abcdef012346";
const article = origin + "/article/news/local/example-inauguration/69-" + storyId;
const other = origin + "/article/news/politics/example-ordinance/69-" + otherId;
const imageBase = "https://media.tegna-media.com/assets/WZZM/images/";
const cover = imageBase + photoId + "/" + photoId + "_750x422.jpg";
const timestamped = imageBase + otherPhotoId + "/20270101T123456/" + otherPhotoId + "_750x422.jpg";
const articleImage = "https://media.tegna-media.com/assets/WZZM/images/article.jpg";
const enclosure = (url = cover, type = "image/jpeg") => `<enclosure url="${url}" length="750" type="${type}" />`;
const item = ({ link = article, guid = storyId, media = enclosure() } = {}) =>
  `<item><link>${link}</link><guid isPermaLink="false">${guid}</guid>${media}</item>`;

const { setup, assertMiss } = rssFixture({ feed, article, items: item(), articleImage, stream: true });

test("WZZM caches exact article and GUID matches for both enclosure layouts", async () => {
  const run = setup({ items: item() + item({ link: other, guid: otherId, media: enclosure(timestamped) }) });
  assert.equal(await run.resolve(), cover);
  assert.equal(await run.resolve(other, { sub: "news" }), timestamped);
  assert.equal(await run.resolve(), cover);
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
});

test("WZZM rejects ambiguous matches, other stations, and invalid photo renditions", async () => {
  for (const items of [
    item({ guid: otherId }),
    item({ link: other, guid: otherId, media: "" }),
    item() + item(),
    item({ media: enclosure() + enclosure(timestamped) }),
    item({ media: enclosure(cover.replace("media.tegna-media.com", "media.tegna-media.com.example")) }),
    item({ media: enclosure(cover.replace("/WZZM/", "/KFSM/")) }),
    item({ media: enclosure(cover.replace(photoId + "_", otherId + "_")) }),
    item({ media: enclosure(cover.replace("_750x422", "_1200x675")) }),
    item({ media: enclosure(cover, "image/png") }),
  ]) await assertMiss({ items });
});

test("WZZM falls back to the article on a clean full-path miss with one lookup left", async () => {
  const items = item({ link: article.replace("example-inauguration", "different-inauguration") });
  for (const budget of [1, 2]) {
    const run = setup({ items, budget });
    assert.equal(await run.resolve(), budget === 2 ? articleImage : "");
    assert.deepEqual(run.requests, [feed, article].slice(0, budget));
    assert.equal(run.charges, budget);
  }
});
