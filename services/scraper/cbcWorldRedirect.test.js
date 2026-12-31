const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const original = "https://www.cbc.ca/news/world/example-report-9.1234567";
const renamed = "/news/world/example-report-updated-9.1234567";
const destination = "https://www.cbc.ca" + renamed;
const feed = "https://rss.cbc.ca/lineup/world.xml";
const cover = "https://i.cbc.ca/ais/12345678-abcd-1234-abcd-123456789abc,12345/full/max/0/default.jpg?im=Crop%2Crect%3D%280%2C0%2C1280%2C720%29%3B";
const article = ({ canonical = destination, lead = cover, social = cover + "Resize%3D620" } = {}) =>
  `<link rel="canonical" href="${canonical}"><meta property="og:image" content="${social}">` +
  `<img data-cy="leadmedia-story-img" src="${lead}">`;
const rss = `<rss><channel><item><link>${original}</link><description><![CDATA[` +
  `<img src="${cover}" width="1280">]]></description></item></channel></rss>`;

function setup({ location = renamed, status = 301, html = article(), budget = 2 } = {}) {
  const requests = [];
  const sources = [];
  let remaining = budget;
  const options = {
    publisherOnly: true, preferArticleImage: true, allowRssFallback: false,
    maxRedirects: 1, maxTransientRetries: 0,
    remainingPublisherRequests: () => remaining,
    takePublisherRequest() {
      if (!remaining) return false;
      remaining--;
      return true;
    },
    onCbcImage: (url, source) => sources.push([url, source]),
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (url, request) => {
      requests.push([url, request.redirect]);
      if (url === feed) return new Response(rss, { headers: { "content-type": "application/xml" } });
      if (url === original) return new Response(null, { status, headers: { location } });
      if (url === destination) return new Response(html, { headers: { "content-type": "text/html" } });
      return new Response(null, { status: 404 });
    },
  };
  return {
    get remaining() { return remaining; },
    sources,
    assertRequests(...urls) {
      assert.deepEqual(requests, urls.map(url => [url, "manual"]));
    },
    resolve(overrides = {}) {
      return imageSource({
        url: original, sub: "worldnews",
        thumbnail: "https://external-preview.redd.it/synthetic.jpg?width=140",
        thumbnailPreviewSince: new Date(Date.now() - 61 * 60 * 1000),
        ...overrides,
      }, options);
    },
  };
}

test("An aged unchecked CBC World preview reserves two slots for a permanent same-story rename", async () => {
  const run = setup();
  assert.equal(await run.resolve(), cover);
  run.assertRequests(original, destination);
  assert.equal(run.remaining, 0);
  assert.deepEqual(run.sources, [[cover, "cbc_article"]]);
});

test("A CBC World rename rejects other hosts, sections, IDs and temporary redirects", async () => {
  for (const options of [
    { location: "https://cbc.ca" + renamed },
    { location: renamed.replace("/world/", "/politics/") },
    { location: renamed.replace("9.1234567", "9.7654321") },
    { status: 302 },
  ]) {
    const run = setup(options);
    assert.equal(await run.resolve(), "");
    run.assertRequests(original);
    assert.equal(run.remaining, 1);
    assert.deepEqual(run.sources, []);
  }
});

test("A CBC World rename requires one final canonical and a verified lead photo", async () => {
  for (const html of [
    article({ canonical: original }),
    article() + `<link rel="canonical" href="${destination}">`,
    article({ social: cover.replace("12345678", "87654321") }),
  ]) {
    const run = setup({ html });
    assert.equal(await run.resolve(), "");
    run.assertRequests(original, destination);
    assert.equal(run.remaining, 0);
    assert.deepEqual(run.sources, []);
  }
});

test("CBC World keeps RSS for fresh or completed checks, single slots and cached matches", async () => {
  for (const [budget, overrides] of [
    [2, { thumbnailPreviewSince: new Date() }],
    [2, { thumbnailQualityCheckedAt: new Date(Date.now() - 61 * 60 * 1000) }],
    [1, {}],
  ]) {
    const run = setup({ budget });
    assert.equal(await run.resolve(overrides), cover);
    assert.equal(await run.resolve(), cover);
    run.assertRequests(feed);
    assert.equal(run.remaining, budget - 1);
    assert.deepEqual(run.sources, [[cover, "cbc_rss"], [cover, "cbc_rss"]]);
  }
});
