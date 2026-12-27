const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const feed = "https://www.pbs.org/newshour/feeds/rss/politics";
const article = "https://www.pbs.org/newshour/politics/example";
const image = "https://d3i6fh83elv35t.cloudfront.net/static/cover.jpg";
const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];
const headers = (values = {}) => ({ get: name => values[name.toLowerCase()] || null });
const item = (link, url = image) =>
  `<item><link>${link}</link><media:content url="${url}" medium="image" width="1024" /></item>`;
const response = items => ({
  ok: true, status: 200, headers: headers({ "content-type": "application/rss+xml" }),
  body: Readable.from([`<rss><channel>${items}</channel></rss>`]),
});
const optionsFor = fetchImpl => ({
  publisherOnly: true, allowRssFallback: false, maxTransientRetries: 0,
  resolveHostname: publicDns, fetchImpl,
});

test("PBS repairs share one cached RSS request and match exact article paths", async () => {
  const requests = [];
  let remaining = 1;
  const options = {
    ...optionsFor(async url => {
      requests.push(url);
      assert.equal(url, feed);
      return response(item(article) + item(article + "-foreign", "https://foreign.example/image.jpg"));
    }),
    takePublisherRequest() {
      if (!remaining) return false;
      remaining -= 1;
      return true;
    },
  };
  const covers = await Promise.all([
    imageSource({ url: article + "?ref=share#fragment" }, options),
    imageSource({ url: article.replace("www.pbs.org", "pbs.org") + "/" }, options),
  ]);
  assert.deepEqual(covers, [image, image]);
  assert.equal(await imageSource({ url: article + "-foreign" }, options), "");
  assert.equal(await imageSource({ url: article + "-other" }, options), "");
  assert.deepEqual(requests, [feed]);
});

test("PBS Nation and Politics cache their own feeds and match only the exact article", async () => {
  const nation = article.replace("/politics/", "/nation/");
  const nationFeed = "https://www.pbs.org/newshour/feeds/rss/nation";
  const photo = image.replace("cover", "nation");
  const requests = [];
  let remaining = 2;
  const options = {
    ...optionsFor(async url => {
      requests.push(url);
      return url === nationFeed ? response(item(nation, photo) + item(nation + "-update")) : response(item(article));
    }),
    takePublisherRequest: () => remaining-- > 0,
    fetchArticleImageImpl: async () => "",
  };
  assert.equal(await imageSource({ url: nation + "?ref=share" }, options), photo);
  assert.equal(await imageSource({ url: article }, options), image);
  assert.equal(await imageSource({ url: nation + "/" }, options), photo);
  assert.equal(await imageSource({ url: nation + "-other" }, options), "");
  assert.equal(await imageSource({ url: nation.replace("/nation/", "/show/") }, options), "");
  assert.deepEqual(requests, [nationFeed, feed]);
  assert.equal(remaining, 0);
});

test("PBS World shares one lookup and skips unmatched or ambiguous stories", async () => {
  const world = article.replace("/politics/", "/world/");
  const duplicate = world + "-duplicate";
  const requests = [];
  let charges = 0;
  const options = {
    ...optionsFor(async url => {
      requests.push(url);
      return response(item(world) + item(duplicate) + item(duplicate) + item(article));
    }),
    takePublisherRequest: () => ++charges === 1,
    fetchArticleImageImpl: async url => { requests.push(url); return ""; },
  };
  assert.equal(await imageSource({ url: world + "?ref=share" }, options), image);
  assert.equal(await imageSource({ url: world + "-update" }, options), "");
  assert.equal(await imageSource({ url: duplicate }, options), "");
  assert.deepEqual(requests, ["https://www.pbs.org/newshour/feeds/rss/world"]);
  assert.equal(charges, 1);
});

test("an exhausted publisher budget leaves PBS available for a later run", async () => {
  let requests = 0;
  const options = optionsFor(async url => {
    requests += 1;
    assert.equal(url, feed);
    return response(item(article));
  });
  assert.equal(await imageSource({ url: article }, { ...options, takePublisherRequest: () => false }), "");
  assert.equal(requests, 0);
  assert.equal(await imageSource({ url: article }, { ...options, takePublisherRequest: () => true }), image);
  assert.equal(requests, 1);
});

test("PBS cache refreshes after 30 minutes and charges each fetch to the budget", async context => {
  let now = Date.now();
  context.mock.method(Date, "now", () => now);
  let requests = 0;
  let charges = 0;
  const options = {
    ...optionsFor(async () => { requests += 1; return response(item(article)); }),
    takePublisherRequest: () => { charges += 1; return true; },
  };
  assert.equal(await imageSource({ url: article }, options), image);
  now += 30 * 60_000 - 1;
  assert.equal(await imageSource({ url: article }, options), image);
  assert.equal(requests, 1);
  now += 1;
  assert.equal(await imageSource({ url: article }, options), image);
  assert.equal(requests, 2);
  assert.equal(charges, 2);
});

test("PBS does not accept spoofed article hosts or unsafe feed image URLs", async () => {
  for (const url of [image.replace(".net/", ".net:8443/"), image.replace("https:", "http:"),
    image.replace("https://", "https://user:pass@"), "https://preview.redd.it/cover.jpg"]) {
    const requests = [];
    const options = {
      ...optionsFor(async requestUrl => {
        requests.push(requestUrl);
        return response(item(article, url));
      }),
      takePublisherRequest: () => requests.length === 0,
    };
    assert.equal(await imageSource({ url: article }, options), "");
    assert.deepEqual(requests, [feed]);
  }
  let fetchedArticle = "";
  const options = {
    ...optionsFor(async () => assert.fail("Unexpected feed request")),
    takePublisherRequest: () => true,
    fetchArticleImageImpl: async url => { fetchedArticle = url; return ""; },
  };
  const spoof = article.replace("pbs.org", "pbs.org.example");
  assert.equal(await imageSource({ url: spoof }, options), "");
  assert.equal(fetchedArticle, spoof);
});

test("PBS feed redirects and timeouts use one bounded request", async () => {
  for (const mode of ["redirect", "timeout"]) {
    const requests = [];
    let charged = false;
    const options = {
      ...optionsFor(async (url, request) => {
        requests.push({ url, request });
        return mode === "timeout" ? new Promise(() => {}) : {
          ok: false, status: 302, headers: headers({ location: "https://reddit.com/feed" }),
        };
      }),
      timeoutMs: 25,
      takePublisherRequest: () => { if (charged) return false; charged = true; return true; },
    };
    assert.equal(await imageSource({ url: article }, options), "");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, feed);
    assert.equal(requests[0].request.redirect, "manual");
    if (mode === "timeout") assert.equal(requests[0].request.signal.aborted, true);
  }
});


test("PBS selects the widest valid feed image", async () => {
  const larger = image.replace("cover.jpg", "large.jpg");
  const items = `<item><link>${article}</link>
    <media:content url="${image}" medium="image" width="640" />
    <media:content url="https://foreign.example/wrong.jpg" medium="image" width="3000" />
    <media:content url="${larger}" medium="image" width="1600" />
    <media:content url="${image}" medium="image" width="1024" /></item>`;
  const options = {
    ...optionsFor(async url => { assert.equal(url, feed); return response(items); }),
    takePublisherRequest: () => true,
  };
  assert.equal(await imageSource({ url: article }, options), larger);
});
