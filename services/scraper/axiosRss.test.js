const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const feed = "https://api.axios.com/feed/top/";
const article = "https://www.axios.com/2026/12/11/world-story";
const otherArticle = "https://www.axios.com/2026/12/11/other-story";
const cover = "https://images.axios.com/signature/0x0:3200x1800/1366x768/cover.jpeg";
const otherCover = "https://images.axios.com/signature/0x0:3200x1800/1366x768/other.jpeg";
const headers = values => ({ get: name => values[name.toLowerCase()] || null });
const media = (url, width) => `<media:content url="${url}" medium="image" width="${width}" />`;
const item = (url, content) => `<item><link>${url}</link>${content}</item>`;
const feedResponse = (...items) => ({
  ok: true, status: 200, headers: headers({ "content-type": "application/rss+xml" }),
  body: Readable.from(["<rss><channel>", ...items, "</channel></rss>"]),
});
const scheduled = {
  publisherOnly: true, maxTransientRetries: 0, maxRedirects: 1,
  resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
};

test("Axios RSS uses the exact story's largest allowed image and shares one request", async () => {
  const requests = [];
  let remaining = 1;
  const options = {
    ...scheduled,
    takePublisherRequest: () => remaining > 0 && Boolean(remaining--),
    fetchImpl: async url => {
      requests.push(url);
      assert.equal(url, feed);
      return feedResponse(
        item(article, media(otherCover, 480) + media(cover, 1280) + media("https://preview.redd.it/image.jpg", 2000)),
        item(otherArticle, media(otherCover, 1280)),
        item("https://axios.com.example.org/2026/12/11/spoof", media(cover, 1280))
      );
    },
  };
  assert.deepEqual(await Promise.all([
    imageSource({ url: article.replace("www.axios.com", "axios.com") + "/?source=share" }, options),
    imageSource({ url: otherArticle }, options),
  ]), [cover, otherCover]);
  assert.equal(await imageSource({ url: article.replace("world-story", "spoof") }, options), "");
  assert.deepEqual(requests, [feed]);
});

test("Axios RSS keeps the bounded feed prefix and charges an article fallback to the same budget", async () => {
  const requests = [];
  let remaining = 2;
  const image = await imageSource({ url: article }, {
    ...scheduled,
    takePublisherRequest: () => remaining > 0 && Boolean(remaining--),
    fetchImpl: async url => {
      requests.push(url);
      if (url === feed) return feedResponse(" ".repeat(256 * 1024), item(article, media(cover, 1280)));
      assert.equal(url, article);
      return { status: 302, headers: headers({ location: "https://reddit.com/story" }) };
    },
  });
  assert.equal(image, "");
  assert.equal(remaining, 0);
  assert.deepEqual(requests, [feed, article]);
});
