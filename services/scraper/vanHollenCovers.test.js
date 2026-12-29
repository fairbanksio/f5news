const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource, isGenericCover } = require("./imageSource");

const article = "https://www.vanhollen.senate.gov/news/videos/watch/example-floor-remarks";
const logo = "https://www.vanhollen.senate.gov/assets/images/sharelogo.jpg";
const videoId = "XyZ123abc_0";
const title = "Example remarks & questions";
const watch = "https://www.youtube.com/watch?v=" + videoId;
const oembed = "https://www.youtube.com/oembed?url=" + encodeURIComponent(watch) + "&format=json";
const thumbnail = "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg";
const iframe = `<iframe src="//www.youtube.com/embed/${videoId}?enablejsapi=1"></iframe>`;
const share = `<a id="share-youtube" href="${watch.replace("https:", "http:")}">Share on YouTube</a>`;
const html = `<!doctype html><html><head><link rel="canonical" href="${article}">
  <meta property="og:url" content="${article}">
  <meta property="og:image" content="${logo}"></head>
  <body><main><h1>Example remarks &amp; questions</h1>${iframe}${share}</main></body></html>`;
const video = {
  title,
  html: iframe,
  author_url: "https://www.youtube.com/@senatorvanhollen",
  provider_name: "YouTube",
  provider_url: "https://www.youtube.com/",
  type: "video",
  thumbnail_url: thumbnail,
  thumbnail_width: 480,
  thumbnail_height: 360,
};

function setup({ page = html, body = JSON.stringify(video), budget = 2, pageStatus = 200, videoStatus = 200 } = {}) {
  const requests = [];
  const options = {
    publisherOnly: true,
    takePublisherRequest: () => requests.length < budget,
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (url, request) => {
      requests.push([url, request.method || "GET", request.redirect]);
      if (url !== article && url !== oembed) throw new Error("Unexpected URL");
      const isPage = url === article;
      const status = isPage ? pageStatus : videoStatus;
      return {
        ok: status === 200,
        status,
        headers: new Headers({ "content-type": isPage ? "text/html" : "application/json" }),
        text: async () => isPage ? page : body,
      };
    },
  };
  return {
    requests,
    resolve: () => imageSource({ sub: "politics", url: article, thumbnail: logo, title }, options),
  };
}

const pageGet = [article, "GET", "manual"];
const videoGet = [oembed, "GET", "manual"];

test("Van Hollen limits the share-logo placeholder to Senate video articles", () => {
  assert.equal(isGenericCover(logo, article), true);
  assert.equal(isGenericCover(logo, article.replace("/videos/watch/", "/press-releases/")), false);
  assert.equal(isGenericCover(logo, article.replace(".senate.gov", ".senate.gov.example")), false);
  assert.equal(isGenericCover(logo, article.replace("https:", "http:")), false);
  assert.equal(isGenericCover(logo.replace("sharelogo", "story-photo"), article), false);
});

test("Van Hollen resolves and reuses the exact story's official YouTube cover", async () => {
  const run = setup();
  assert.equal(await run.resolve(), thumbnail);
  assert.equal(await run.resolve(), thumbnail);
  assert.deepEqual(run.requests, [pageGet, videoGet]);
});

test("Van Hollen uses an explicitly published story photo without looking up YouTube", async () => {
  const photo = logo.replace("sharelogo", "example-story-photo");
  const run = setup({ page: html.replace(logo, photo) });
  assert.equal(await run.resolve(), photo);
  assert.deepEqual(run.requests, [pageGet]);
});

test("Van Hollen skips YouTube when the Senate video identity is missing or ambiguous", async () => {
  const otherArticle = article.replace("floor", "committee");
  for (const [label, page] of [
    ["canonical", html.replace(`href="${article}"`, `href="${otherArticle}"`)],
    ["og:url", html.replace(`content="${article}"`, `content="${otherArticle}"`)],
    ["second main", html.replace("</body>", "<main></main></body>")],
    ["second iframe", html.replace(iframe, iframe + iframe)],
    ["missing share link", html.replace(share, "")],
    ["different share ID", html.replace(share, share.replace(videoId, "AbC987xyz_1"))],
  ]) {
    const run = setup({ page });
    assert.equal(await run.resolve(), "", label);
    assert.deepEqual(run.requests, [pageGet], label);
  }
});

test("Van Hollen rejects unrelated or untrusted YouTube metadata", async () => {
  for (const [key, value] of [
    ["title", "Unrelated title"],
    ["html", iframe.replace(videoId, "AbC987xyz_1")],
    ["author_url", "https://www.youtube.com/@anotherchannel"],
    ["provider_name", "Other service"],
    ["type", "photo"],
    ["thumbnail_url", thumbnail.replace(videoId, "AbC987xyz_1")],
    ["thumbnail_url", thumbnail.replace("hqdefault", "mqdefault")],
  ]) {
    const run = setup({ body: JSON.stringify({ ...video, [key]: value }) });
    assert.equal(await run.resolve(), "", key);
    assert.deepEqual(run.requests, [pageGet, videoGet], key);
  }
});

test("Van Hollen stays within the request budget and handles upstream failures", async () => {
  for (const [options, requests] of [
    [{ budget: 0 }, []],
    [{ budget: 1 }, [pageGet]],
    [{ pageStatus: 403 }, [pageGet]],
    [{ videoStatus: 429 }, [pageGet, videoGet]],
    [{ body: "not JSON" }, [pageGet, videoGet]],
  ]) {
    const run = setup(options);
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, requests);
  }
});
