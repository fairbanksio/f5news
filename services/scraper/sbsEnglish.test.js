const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const id = "N1000001234";
const otherId = "N1000005678";
const mobile = "https://mnews.sbs.co.kr/english/article.do?newsId=" + id;
const desktop = "https://news.sbs.co.kr/english/article.do?newsId=" + id;
const canonical = desktop.replace("newsId=", "news_id=");
const image = "https://img.sbs.co.kr/newimg/news/20261217/123456789_1280.jpg";

const canonicalTag = '<link rel="canonical" href="' + canonical + '">';
const ogUrl = '<meta property="og:url" content="' + canonical + '">';
const ogImage = '<meta property="og:image" content="' + image + '">';
const html = "<html><head>" + canonicalTag + ogUrl + ogImage + "</head><body></body></html>";

function setup({ body = html, status = 200, budget = 1, networkError = false } = {}) {
  const requests = [];
  const fallbackRequests = [];
  let budgetChecks = 0;
  const options = {
    publisherOnly: true,
    takePublisherRequest: () => ++budgetChecks <= budget,
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (url, { method = "GET", redirect }) => {
      requests.push({ url, method, redirect });
      if (networkError) throw new Error("fixture transport failure");
      return new Response(body, {
        status,
        headers: { "content-type": "text/html; charset=utf-8", ...(status === 302 ? { location: mobile } : {}) },
      });
    },
    fetchArticleImageImpl: async url => { fallbackRequests.push(url); return ""; },
  };

  return {
    requests, fallbackRequests,
    get budgetChecks() { return budgetChecks; },
    resolve: (url = mobile) => imageSource({ sub: "worldnews", title: "Example report", url }, options),
  };
}

const expectedRequest = { url: desktop, method: "GET", redirect: "manual" };

test("SBS English uses one cached desktop GET for an exact mobile article", async () => {
  const run = setup();
  assert.equal(await run.resolve(), image);
  assert.equal(await run.resolve(), image);
  assert.deepEqual(run.requests, [expectedRequest]);
  assert.equal(run.budgetChecks, 1);
  assert.deepEqual(run.fallbackRequests, []);
});

test("SBS English does not use the desktop lookup for other inputs", async () => {
  for (const url of [
    mobile.replace("https:", "http:"),
    mobile.replace("mnews.sbs.co.kr", "mnews.sbs.co.kr.example"),
    mobile.replace("/english/", "/news/"),
    mobile.replace(id, "N123"),
    mobile.replace("newsId=", "news_id="),
    mobile + "&edition=other",
    mobile + "&newsId=" + id,
  ]) {
    const run = setup();
    assert.equal(await run.resolve(url), "");
    assert.deepEqual(run.requests, []);
  }
});

test("SBS English requires unique canonical and Open Graph tags for the same article and a trusted image", async () => {
  for (const body of [
    html.replace(canonicalTag, canonicalTag.replace(id, otherId)),
    html.replace(canonical, desktop),
    html.replace(canonicalTag, canonicalTag.repeat(2)),
    html.replace(ogUrl, ogUrl.replace(id, otherId)),
    html.replace(ogUrl, ogUrl.repeat(2)),
    html.replace(ogImage, ogImage.repeat(2)),
    html.replace(image, image.replace("img.sbs.co.kr", "img.sbs.co.kr.example")),
    html.replace(image, image.replace("_1280.jpg", "_320.jpg")),
  ]) {
    const run = setup({ body });
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, [expectedRequest]);
    assert.deepEqual(run.fallbackRequests, []);
  }

  const separateArticle = setup({ budget: 2 });
  assert.equal(await separateArticle.resolve(), image);
  assert.equal(await separateArticle.resolve(mobile.replace(id, otherId)), "");
  assert.deepEqual(separateArticle.requests, [expectedRequest, { ...expectedRequest, url: desktop.replace(id, otherId) }]);
  assert.deepEqual(separateArticle.fallbackRequests, []);
});

test("SBS English stops on cache misses, failed requests, redirects, and budget denial", async () => {
  for (const config of [{ body: "<html></html>" }, { status: 429 }, { status: 302 }, { networkError: true }]) {
    const run = setup(config);
    assert.equal(await run.resolve(), "");
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, [expectedRequest]);
    assert.equal(run.budgetChecks, 1);
    assert.deepEqual(run.fallbackRequests, []);
  }

  const denied = setup({ budget: 0 });
  assert.equal(await denied.resolve(), "");
  assert.equal(denied.budgetChecks, 1);
  assert.deepEqual(denied.requests, []);
  assert.deepEqual(denied.fallbackRequests, []);
});
