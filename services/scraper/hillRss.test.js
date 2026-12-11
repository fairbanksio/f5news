const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const feed = "https://thehill.com/feed/?feed=partnerfeed-news-feed&format=rss";
const house = "https://thehill.com/homenews/house/6273375-house-story/";
const stocks = "https://thehill.com/business/6273145-stocks-story/";
const houseCover = "https://thehill.com/wp-content/uploads/sites/2/2026/12/house.jpg?w=900";
const stocksCover = "https://thehill.com/wp-content/uploads/sites/2/2026/12/stocks.jpg?w=900";
const headers = values => ({ get: name => values[name.toLowerCase()] || null });
const enclosure = (url, type = "image/jpeg") => `<enclosure url="${url}" type="${type}" />`;
const item = (url, enclosures) => `<item><link>${url}</link>${enclosures}</item>`;
const feedResponse = items => ({
  ok: true, status: 200, headers: headers({ "content-type": "application/rss+xml" }),
  body: Readable.from([`<rss><channel>${items}</channel></rss>`]),
});
const scheduled = {
  publisherOnly: true, maxTransientRetries: 0, maxRedirects: 1,
  resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
};

test("scheduled Hill repairs share one 30-minute feed refresh across exact article matches", async context => {
  let now = Date.now();
  context.mock.method(Date, "now", () => now);
  const requests = [];
  let budget = 1;
  const options = {
    ...scheduled,
    takePublisherRequest: () => budget > 0 && Boolean(budget--),
    fetchImpl: async (url, request) => {
      requests.push(url);
      assert.equal(url, feed);
      assert.equal(request.redirect, "manual");
      assert.equal(request.headers["User-Agent"], "F5News/1.0 (+https://f5.news)");
      return feedResponse(item(house, enclosure(houseCover)) + item(stocks, enclosure(stocksCover)));
    },
  };
  const covers = await Promise.all([
    imageSource({ url: house + "?source=share" }, options),
    imageSource({ url: stocks.replace("thehill.com", "www.thehill.com").slice(0, -1) }, options),
  ]);
  assert.deepEqual(covers, [houseCover, stocksCover]);
  assert.equal(await imageSource({ url: house.replace("house-story", "other-story") }, options), "");
  assert.deepEqual(requests, [feed]);

  now += 30 * 60_000;
  assert.equal(await imageSource({ url: house }, options), "");
  assert.deepEqual(requests, [feed]);
  budget = 1;
  assert.equal(await imageSource({ url: house }, options), houseCover);
  assert.deepEqual(requests, [feed, feed]);
});

test("scheduled Hill repairs reject unsafe enclosures and fall back within the same budget", async () => {
  const requests = [];
  let budget = 2;
  const result = await imageSource({ url: house }, {
    ...scheduled,
    takePublisherRequest: () => budget > 0 && Boolean(budget--),
    fetchImpl: async url => {
      requests.push(url);
      if (url === feed) return feedResponse(item(house,
        enclosure("https://preview.redd.it/post.jpg") +
        enclosure(houseCover.replace("https:", "http:")) +
        enclosure(houseCover, "audio/mpeg") +
        enclosure(houseCover.replace("/wp-content/uploads/", "/outside/"))));
      assert.equal(url, house);
      return { ok: false, status: 302, headers: headers({ location: "https://www.reddit.com/story" }) };
    },
  });
  assert.equal(result, "");
  assert.equal(budget, 0);
  assert.deepEqual(requests, [feed, house]);
});
