const assert = require("node:assert/strict");
const { imageSource } = require("../imageSource");

async function assertFeedCacheRefresh(context, { article, feed, image, optionsFor, makeResponse }) {
  let now = Date.now();
  context.mock.method(Date, "now", () => now);
  const requests = [];
  let charges = 0;
  const options = {
    ...optionsFor(async url => {
      requests.push(url);
      return makeResponse();
    }),
    takePublisherRequest: () => { charges += 1; return true; },
  };
  assert.equal(await imageSource({ url: article }, { ...options, takePublisherRequest: () => false }), "");
  assert.deepEqual(requests, []);
  assert.equal(await imageSource({ url: article }, options), image);
  assert.deepEqual(requests, [feed]);

  now += 30 * 60_000 - 1;
  assert.equal(await imageSource({ url: article }, options), image);
  assert.deepEqual(requests, [feed]);

  now += 1;
  assert.equal(await imageSource({ url: article }, options), image);
  assert.deepEqual(requests, [feed, feed]);
  assert.equal(charges, 2);
}

module.exports = { assertFeedCacheRefresh };
