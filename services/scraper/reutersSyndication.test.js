const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource, publisherBudgetUrl } = require("./imageSource");

const title = "Example council's officials review public funding after annual community vote";
const slug = "example-councils-officials-review-public-funding-after-annual-community-vote";
const article = `https://www.reuters.com/world/example/${slug}-2026-12-18/`;
const partner = `https://wzuu.com/2026/12/18/${slug}/`;
const social = "https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=reuters.com&limit=50&filter=posts_no_replies";
const image = "https://storage.googleapis.com/media.mwcradio.com/mimesis/2026-12/18/2026-12-18T120000Z_1_LYNXMPEMBH001_RTROPTP_3_EXAMPLE-COUNCIL.JPG";

function fixture({ canonical = partner, ogImage = image, ...changes } = {}) {
  const data = {
    "@context": "https://schema.org", "@type": "NewsArticle", headline: title,
    image: [image], datePublished: "2026-12-18T12:00:00+00:00",
    author: [{ "@type": "Person", name: "Thomson Reuters" }], ...changes,
  };
  return `<html><head><meta property="og:url" content="${canonical}"><meta property="og:image" content="${ogImage}"><script type="application/ld+json">${JSON.stringify(data)}</script></head></html>`;
}

function setup({ body = fixture(), expectedPartner = partner, budget = 2, feedStatus = 200, feedBody = '{"feed":[]}', status = 200, location, contentType = "text/html" } = {}) {
  const requests = [];
  let articles = 0;
  const options = {
    publisherOnly: true, allowRssFallback: false,
    takePublisherRequest: () => requests.length < budget,
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (url, request) => {
      requests.push({ url, method: request.method || "GET" });
      assert.equal(request.redirect, "manual");
      assert.equal(request.method || "GET", "GET");
      const isFeed = url === social;
      if (!isFeed) assert.equal(url, expectedPartner);
      const code = isFeed ? feedStatus : status;
      return { ok: code >= 200 && code < 300, status: code,
        headers: new Headers({ "content-type": isFeed ? "application/json" : contentType, ...(location ? { location } : {}) }),
        text: async () => isFeed ? feedBody : body };
    },
    fetchArticleImageImpl: async () => { articles += 1; return ""; },
  };
  return { requests, get articles() { return articles; },
    resolve: (url = article, headline = title, fields = {}) => imageSource({ sub: "news", url, title: headline, ...fields }, options) };
}
const expected = [{ url: social, method: "GET" }, { url: partner, method: "GET" }];

test("Reuters uses a matching credited syndication cover after a successful social miss and caches both requests", async () => {
  const run = setup();
  assert.equal(await run.resolve(), image);
  assert.equal(await run.resolve(), image);
  assert.deepEqual(run.requests, expected);
  assert.equal(run.articles, 0);
});

test("Reuters checks the complete wire headline when its slug omits connectors and the final word", async () => {
  const headline = title.replace("funding", "funding for") + " concludes";
  const canonical = partner.replace("funding-", "funding-for-").replace("vote/", "vote-concludes/");
  const run = setup({ expectedPartner: canonical, body: fixture({ canonical, headline: headline.replace("'", "’") }) });
  assert.equal(await run.resolve(article, headline), image);
  assert.deepEqual(run.requests.map(r => r.url), [social, canonical]);
});

test("Reuters verifies the same complete partner headline when its slug keeps or omits from", async () => {
  const headline = "Example board reviews plans to borrow funds from nearby council";
  const canonical = "https://wzuu.com/2026/12/18/example-board-reviews-plans-to-borrow-funds-from-nearby-council/";
  for (const wireSlug of ["example-board-reviews-plans-borrow-funds-from-nearby-council", "example-board-reviews-plans-borrow-funds-nearby-council"]) {
    const url = `https://www.reuters.com/world/example/${wireSlug}-2026-12-18/`;
    const run = setup({ expectedPartner: canonical, body: fixture({ canonical, headline }) });
    assert.equal(await run.resolve(url, headline), image);
    assert.deepEqual(run.requests.map(r => r.url), [social, canonical]);
    assert.equal(run.articles, 0);
  }
});

test("Reuters requires the full normalized headline and a matching dated URL slug", async () => {
  for (const [url, headline] of [
    [article.replace(slug, slug + "-other"), title],
    [article, "Different officials review public funding after annual community vote"],
    [article, "Example council reviews funds"],
    [article, title.replace("Example", "E\u200bxample")],
  ]) {
    const run = setup();
    assert.equal(await run.resolve(url, headline), "");
    assert.deepEqual(run.requests, [expected[0]]);
    assert.equal(run.articles, 0);
  }
});

test("Reuters does not request syndication after failed social lookup or denied budget", async () => {
  for (const options of [{ budget: 0 }, { budget: 1 }, { feedStatus: 403 }, { feedStatus: 429 }, { feedBody: "invalid" }]) {
    const run = setup(options);
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, options.budget === 0 ? [] : [expected[0]]);
    assert.equal(run.articles, 0);
  }
});

test("Reuters rejects incomplete, unrelated or conflicting syndication metadata", async () => {
  for (const changes of [
    { headline: "Different council officials review funding after another community vote" },
    { datePublished: "2026-12-19T00:00:00Z" },
    { datePublished: "2026-12-18T23:30:00-02:00" },
    { author: [{ name: "Example News" }] }, { author: [] },
    { image: [image, image.replace("COUNCIL", "OTHER")] }, { image: [] },
    { ogImage: image.replace("COUNCIL", "OTHER") },
    { canonical: partner + "other/" },
    { canonical: partner.replace("wzuu.com", "wzuu.com.example") },
    { canonical: partner.replace("https:", "http:") },
  ]) {
    const run = setup({ body: fixture(changes) });
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, expected);
    assert.equal(run.articles, 0);
  }
});

test("Reuters rejects unsafe or unrelated image URLs even when metadata agrees", async () => {
  for (const unsafe of [
    image.replace("https:", "http:"),
    image.replace("storage.googleapis.com", "storage.googleapis.com.example"),
    image.replace("storage.googleapis.com", "user@storage.googleapis.com"),
    image.replace("storage.googleapis.com", "storage.googleapis.com:8443"),
    image.replace("media.mwcradio.com", "other-bucket"),
    image + "?unexpected=1", image + "#fragment",
    "https://127.0.0.1/image.jpg",
  ]) {
    const run = setup({ body: fixture({ ogImage: unsafe, image: [unsafe] }) });
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, expected);
    assert.equal(run.articles, 0);
  }
});

test("Reuters does not follow syndication redirects or fetch article pages on a miss", async () => {
  for (const options of [
    { body: "<html></html>" }, { status: 403 }, { status: 404 },
    { status: 302, location: partner },
    { status: 301, location: "https://127.0.0.1/private" },
  ]) {
    const run = setup(options);
    assert.equal(await run.resolve(), "");
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, expected);
    assert.equal(run.articles, 0);
  }
});

const rewrittenTitle = "Example retailers announce major funding changes nationwide";
const originalSlug = "example-retailers-outline-major-financing-deal-friday";
const rewrittenArticle = `https://www.reuters.com/world/example/${originalSlug}-2026-12-18/`;
const searchUrl = `https://wzuu.com/wp-json/wp/v2/posts?search=${encodeURIComponent(rewrittenTitle)}&per_page=2`;
const partnerSlug = "example-retailers-outline-major-financing-deal-for-friday";

function searchPost(changes = {}) {
  return {
    id: 12345, date: "2026-12-17T22:06:00", date_gmt: "2026-12-18T03:06:58",
    slug: partnerSlug, status: "publish", type: "post", author: 1794118,
    link: `https://wzuu.com/2026/12/17/${partnerSlug}/`,
    title: { rendered: rewrittenTitle },
    content: { rendered: "<p>EXAMPLE, Dec 18 (Reuters) - Retailers announced funding changes.</p>" },
    meta: { _thumbnail_url: image }, ...changes,
  };
}
function searchRun(posts = [searchPost()], options = {}) {
  return setup({ expectedPartner: searchUrl, body: JSON.stringify(posts), contentType: "application/json", ...options });
}

const retrySlug = "example-council-approved-library-funding-report-says";
const retryTitle = "Example council approved library funding, report says";
const retryArticle = `https://www.reuters.com/legal/government/${retrySlug}-2026-12-28/`;
const retryPartner = `https://wzuu.com/2026/12/28/${retrySlug}/`;
const retryUrl = `https://wzuu.com/wp-json/wp/v2/posts?slug=${retrySlug}&per_page=2`;
const retryImage = "https://storage.googleapis.com/media.mwcradio.com/mimesis/2026-12/28/2026-12-28T164818Z_1_LYNXMPEMBR001_RTROPTP_3_EXAMPLE-COUNCIL.JPG";
const retryFields = { thumbnailQualityCheckedAt: new Date("2026-12-28T10:12:00-08:00"), thumbnail: "" };
const retryRequest = [expected[0], { url: retryUrl, method: "GET" }];

const retryPost = (changes = {}) => searchPost({
  date: "2026-12-28T11:48:00", date_gmt: "2026-12-28T16:48:18",
  slug: retrySlug, link: retryPartner, title: { rendered: retryTitle }, featured_media: 0,
  content: { rendered: "<p>By Example Reporter</p>\n<p>WASHINGTON, Dec 28 (Reuters) - Details.</p>" },
  meta: { _thumbnail_url: retryImage },
  ...changes,
});

test("Reuters checks the official feed before a cached WZUU JSON retry", async () => {
  const run = searchRun([retryPost()], { expectedPartner: retryUrl, budget: 2 });
  assert.equal(await run.resolve(retryArticle, retryTitle, retryFields), retryImage);
  assert.equal(await run.resolve(retryArticle, retryTitle, { ...retryFields, thumbnail: undefined }), retryImage);
  assert.deepEqual(run.requests, retryRequest);
  assert.equal(run.articles, 0);
});

test("Reuters uses the complete partner slug when the URL omits only the word on", async () => {
  const headline = "Example council does not support vote on library funding";
  const full = "example-council-does-not-support-vote-on-library-funding";
  const url = retryArticle.replace(retrySlug, full.replace("-on-", "-"));
  const lookup = retryUrl.replace(retrySlug, full);
  const post = retryPost({ slug: full, link: retryPartner.replace(retrySlug, full), title: { rendered: headline } });
  const run = searchRun([post], { expectedPartner: lookup });
  assert.equal(await run.resolve(url, headline, { sub: "worldnews" }), retryImage);
  assert.equal(await run.resolve(url, headline, retryFields), retryImage);
  assert.deepEqual(run.requests.map(request => request.url), [social, lookup]);
  assert.equal(run.articles, 0);

  const mismatch = searchRun([post], { expectedPartner: lookup });
  assert.equal(await mismatch.resolve(url.replace("-not-", "-"), headline), "");
  assert.deepEqual(mismatch.requests, [expected[0]]);
});

test("Reuters retries an exact compact slug with the full partner slug and decoded headline", async () => {
  const headline = 'Example council votes to extend "emergency funding" through December';
  const fullSlug = "example-council-votes-to-extend-emergency-funding-through-december";
  const compactSlug = fullSlug.replace("-to-", "-");
  const url = retryArticle.replace(retrySlug, compactSlug);
  const canonical = retryPartner.replace(retrySlug, fullSlug);
  const lookup = retryUrl.replace(retrySlug, fullSlug);
  const rendered = headline.replace('"emergency funding"', "&#8220;emergency funding&#8221;");
  const post = retryPost({ slug: fullSlug, link: canonical, title: { rendered } });

  const firstCheck = setup({ expectedPartner: canonical, body: fixture({ canonical, headline, datePublished: post.date_gmt + "Z" }) });
  assert.equal(await firstCheck.resolve(url, headline), image);
  assert.deepEqual(firstCheck.requests.map(request => request.url), [social, canonical]);

  for (const [candidate, result] of [
    [post, retryImage],
    [{ ...post, title: { rendered: rendered.replace("extend", "revoke") } }, ""],
    [{ ...post, slug: compactSlug, link: canonical.replace(fullSlug, compactSlug) }, ""],
  ]) {
    const run = searchRun([candidate], { expectedPartner: lookup });
    assert.equal(await run.resolve(url, headline, retryFields), result);
    assert.deepEqual(run.requests, [expected[0], { url: lookup, method: "GET" }]);
    assert.equal(run.articles, 0);
  }
});

test("Reuters exact missing-cover retries reject a mismatched headline or slug", async () => {
  const invalid = [
    { title: { rendered: retryTitle + " today" } },
    { slug: retrySlug.replace("-library-", "-for-library-"), link: retryPartner.replace("-library-", "-for-library-") },
  ];
  for (const changes of invalid) {
    const run = searchRun([retryPost(changes)], { expectedPartner: retryUrl });
    assert.equal(await run.resolve(retryArticle, retryTitle, retryFields), "");
    assert.deepEqual(run.requests, retryRequest);
    assert.equal(run.articles, 0);
  }
});

test("Reuters skips the exact partner retry after a failed official lookup or denied budget", async () => {
  for (const options of [{ budget: 1 }, { feedStatus: 403 }]) {
    const run = searchRun([retryPost()], { expectedPartner: retryUrl, ...options });
    assert.equal(await run.resolve(retryArticle, retryTitle, retryFields), "");
    assert.deepEqual(run.requests, [expected[0]]);
    assert.equal(run.articles, 0);
  }
});

test("Reuters keeps prior routes outside exact blank-cover retries on even checked hours", async () => {
  for (const fields of [
    {},
    { thumbnailQualityCheckedAt: null },
    { thumbnailQualityCheckedAt: "invalid" },
    { thumbnailQualityCheckedAt: new Date("2026-12-28T09:12:00-08:00") },
    { ...retryFields, thumbnail: "https://external-preview.redd.it/example.jpg?width=140" },
  ]) {
    const run = setup();
    assert.equal(await run.resolve(article, title, fields), image);
    assert.deepEqual(run.requests, expected);
  }
  const run = searchRun();
  assert.equal(await run.resolve(rewrittenArticle, rewrittenTitle, retryFields), image);
  assert.deepEqual(run.requests.map(r => r.url), [social, searchUrl]);
});

test("Reuters finds one rewritten wire headline by original slug and caches the JSON search", async () => {
  const run = searchRun([searchPost({ date_gmt: "2025-12-18T03:06:58" }), searchPost()]);
  assert.equal(await run.resolve(rewrittenArticle, rewrittenTitle), image);
  assert.equal(await run.resolve(rewrittenArticle, rewrittenTitle), image);
  assert.deepEqual(run.requests.map(r => r.url), [social, searchUrl]);
  assert.equal(run.articles, 0);
});

test("Reuters search requires one matching dated credited published post", async () => {
  const invalid = [
    { date_gmt: "2026-12-19T03:06:58" },
    { date: "2026-12-16T22:06:00" },
    { slug: null },
    { slug: partnerSlug + "-other", link: `https://wzuu.com/2026/12/17/${partnerSlug}-other/` },
    { link: `https://wzuu.com/2026/12/18/${partnerSlug}/` },
    { link: `https://wzuu.com.example/2026/12/17/${partnerSlug}/` },
    { author: 123 }, { status: "draft" }, { type: "page" },
    { meta: { _thumbnail_url: image + "?unexpected=1" } },
    { title: { rendered: rewrittenTitle + " updated" } },
    { content: { rendered: "<p>EXAMPLE, Dec 18 - Retailers announced funding changes.</p>" } },
  ];
  for (const changes of invalid) {
    const run = searchRun([searchPost(changes)]);
    assert.equal(await run.resolve(rewrittenArticle, rewrittenTitle), "");
    assert.deepEqual(run.requests.map(r => r.url), [social, searchUrl]);
  }
  for (const posts of [[], [searchPost(), searchPost({ id: 67890 })]]) {
    const run = searchRun(posts);
    assert.equal(await run.resolve(rewrittenArticle, rewrittenTitle), "");
  }
});

test("Reuters respects the search budget and caches failures", async () => {
  const denied = searchRun(undefined, { budget: 1 });
  assert.equal(await denied.resolve(rewrittenArticle, rewrittenTitle), "");
  assert.deepEqual(denied.requests, [expected[0]]);
  assert.equal(denied.articles, 0);

  for (const options of [{ status: 403 }, { status: 302, location: searchUrl }, { body: "invalid" }]) {
    const run = searchRun(undefined, options);
    assert.equal(await run.resolve(rewrittenArticle, rewrittenTitle), "");
    assert.equal(await run.resolve(rewrittenArticle, rewrittenTitle), "");
    assert.deepEqual(run.requests.map(r => r.url), [social, searchUrl]);
    assert.equal(run.articles, 0);
  }
});

test("Reuters search accepts an inserted connector in the partner slug", async () => {
  const connectorSlug = originalSlug.replace("-friday", "-in-friday");
  const run = searchRun([searchPost({ slug: connectorSlug, link: `https://wzuu.com/2026/12/17/${connectorSlug}/` })]);
  assert.equal(await run.resolve(rewrittenArticle, rewrittenTitle), image);
});

const fromPartnerSlug = "example-retailers-outline-major-financing-from-regional-banks-for-friday";
const fromWireSlug = "example-retailers-outline-major-financing-regional-banks-friday";
const fromArticle = rewrittenArticle.replace(originalSlug, fromWireSlug);
const fromPost = (slug = fromPartnerSlug, changes = {}) => searchPost({
  slug, link: `https://wzuu.com/2026/12/17/${slug}/`, ...changes,
});

test("Reuters finds an exact revised title when the compacted wire slug omits one interior from", async () => {
  const run = searchRun([fromPost()]);
  assert.equal(await run.resolve(fromArticle, rewrittenTitle), image);
  assert.equal(await run.resolve(fromArticle, rewrittenTitle), image);
  assert.deepEqual(run.requests.map(request => request.url), [social, searchUrl]);
  assert.equal(run.articles, 0);
});

test("Reuters rejects other slug omissions and inexact or duplicate revised titles", async () => {
  for (const [url, posts] of [
    [fromArticle.replace(fromWireSlug, fromPartnerSlug.replace("-for-", "-").replace("-outline-", "-")), [fromPost()]],
    [fromArticle, [fromPost(fromPartnerSlug.replace("-banks-", "-banks-from-"))]],
    [fromArticle, [fromPost(fromPartnerSlug, { title: { rendered: rewrittenTitle.replace("changes", "cuts") } })]],
    [fromArticle, [fromPost(), fromPost(fromPartnerSlug, { id: 67890 })]],
  ]) {
    const run = searchRun(posts);
    assert.equal(await run.resolve(url, rewrittenTitle), "");
    assert.deepEqual(run.requests.map(request => request.url), [social, searchUrl]);
    assert.equal(run.articles, 0);
  }
});

test("Reuters search skips rewrites without enough original slug evidence", async () => {
  for (const [url, headline] of [
    [rewrittenArticle.replace(originalSlug, "example-retailers-major-deal"), rewrittenTitle],
    [rewrittenArticle, rewrittenTitle.replace("Example", "Different")],
    [rewrittenArticle, "Example shops announce funding changes nationwide"],
    [rewrittenArticle, "Example retailers outline major financing deal on Saturday"],
  ]) {
    const run = searchRun();
    assert.equal(await run.resolve(url, headline), "");
    assert.deepEqual(run.requests.map(r => r.url), [social]);
  }
});

const attributionSlug = "example-says-retailers-review-major-funding-changes";
const attributionArticle = `https://www.reuters.com/world/example/${attributionSlug}-2026-12-18/`;
const attributionTitle = "Residents back major funding for retailers, says Example";
const partnerTitle = "Example says residents back major funding for retailers";
const exactSlugUrl = `https://wzuu.com/wp-json/wp/v2/posts?slug=${attributionSlug}&per_page=2`;

function attributionPost(changes = {}) {
  return searchPost({
    slug: attributionSlug, link: `https://wzuu.com/2026/12/17/${attributionSlug}/`,
    title: { rendered: partnerTitle }, ...changes,
  });
}

test("Reuters finds a rotated attribution headline by exact slug after a social miss", async () => {
  const run = searchRun([attributionPost()], { expectedPartner: exactSlugUrl });
  assert.equal(await run.resolve(attributionArticle, attributionTitle), image);
  assert.equal(await run.resolve(attributionArticle, attributionTitle), image);
  assert.deepEqual(run.requests.map(r => r.url), [social, exactSlugUrl]);
  assert.equal(run.articles, 0);
});

test("Reuters exact slug lookup requires the full reordered headline and exact slug", async () => {
  const connectorSlug = attributionSlug.replace("-funding-", "-funding-for-");
  const otherSlug = attributionSlug + "-other";
  const invalid = [
    { title: { rendered: partnerTitle + " today" } },
    { title: { rendered: partnerTitle.replace("Example", "Another Official") } },
    { title: { rendered: attributionTitle } },
    { slug: otherSlug, link: `https://wzuu.com/2026/12/17/${otherSlug}/` },
    { slug: connectorSlug, link: `https://wzuu.com/2026/12/17/${connectorSlug}/` },
  ];
  for (const changes of invalid) {
    const run = searchRun([attributionPost(changes)], { expectedPartner: exactSlugUrl });
    assert.equal(await run.resolve(attributionArticle, attributionTitle), "", JSON.stringify(changes));
    assert.deepEqual(run.requests.map(r => r.url), [social, exactSlugUrl]);
    assert.equal(run.articles, 0);
  }
});

const summary = "Wire report: Retailers in the example district have published detailed community plans. " +
  "Shoppers in several towns will have new options, according to people familiar with the proposals.";
const termsUrl = "https://wzuu.com/wp-json/wp/v2/posts?search=example%20retailers&after=2026-12-17T00:00:00&before=2026-12-19T00:00:00&per_page=2";
const creditedPost = searchPost({
  title: { rendered: "Example retailers outline major financing deal for Friday" },
  content: { rendered: "<p>By Example Reporter</p>\n<p>EXAMPLE, Dec 18 (Reuters) - Details.</p>" },
});

test("Reuters varies a long revised headline search only on a missing cover retry", async () => {
  const headline = rewrittenTitle + " after a regional vote";
  const post = searchPost({ title: { rendered: headline } });
  const initial = searchUrl.replace(encodeURIComponent(rewrittenTitle), encodeURIComponent(headline));
  const wrongSlug = partnerSlug + "-today";
  for (const [fields, expectedPartner, posts, result] of [
    [{}, initial, [post], image],
    [retryFields, termsUrl, [post], image],
    [retryFields, termsUrl, [searchPost()], ""],
    [retryFields, termsUrl, [{ ...post, slug: wrongSlug, link: post.link.replace(partnerSlug, wrongSlug) }], ""],
    [retryFields, termsUrl, [post, post], ""],
  ]) {
    const run = searchRun(posts, { expectedPartner });
    assert.equal(await run.resolve(rewrittenArticle, headline, fields), result);
    assert.deepEqual(run.requests.map(request => request.url), [social, expectedPartner]);
    assert.equal(run.articles, 0);
  }
});

test("Reuters uses shared terms for long summaries and verifies the full dated partner slug", async () => {
  const run = searchRun([creditedPost], { expectedPartner: termsUrl });
  assert.ok(summary.length > 180);
  assert.equal(await run.resolve(rewrittenArticle, summary), image);
  assert.equal(await run.resolve(rewrittenArticle, summary.padEnd(300, ".")), image);
  assert.deepEqual(run.requests.map(r => r.url), [social, termsUrl]);
  assert.equal(run.articles, 0);
});

test("Reuters long summaries require matching wire stories and enough shared terms", async () => {
  for (const posts of [
    [searchPost()],
    [{ ...creditedPost, slug, link: partner, title: { rendered: title } }],
  ]) {
    const run = searchRun(posts, { expectedPartner: termsUrl });
    assert.equal(await run.resolve(rewrittenArticle, summary), "");
    assert.deepEqual(run.requests.map(r => r.url), [social, termsUrl]);
  }
  for (const text of [summary.padEnd(301, "."), summary.replace("Retailers", "Residents")]) {
    const run = searchRun([creditedPost]);
    assert.equal(await run.resolve(rewrittenArticle, text), "");
    assert.deepEqual(run.requests, [expected[0]]);
  }
});

test("Reuters folds accents for slugs without accepting a different wire headline", async () => {
  const headline = title.replace("Example", "Éxample");
  const run = setup({ body: fixture({ headline }) });
  assert.equal(await run.resolve(article, headline.normalize("NFD")), image);
  assert.equal(await run.resolve(article, title), "");
  assert.deepEqual(run.requests, expected);
});

test("Reuters uses a dated partner search for Unicode summaries", async () => {
  const headline = "Example retailers announce changes to the São Paulo and İstanbul stores";
  const run = searchRun([creditedPost], { expectedPartner: termsUrl });
  assert.equal(await run.resolve(rewrittenArticle, headline), image);
  assert.equal(await run.resolve(rewrittenArticle, headline.normalize("NFD")), image);
  assert.deepEqual(run.requests.map(r => r.url), [social, termsUrl]);
  assert.equal(run.articles, 0);
});

const truncatedSlug = "example-council-reviews-technical-reports-neighborhood-housing-permits";
const truncatedArticle = `https://www.reuters.com/world/example/${truncatedSlug}-2026-12-18/`;
const truncatedTitle = "Example council plans changes to housing permits, authorizes safety inspections";
const longerPartnerSlug = truncatedSlug.replace("-neighborhood-", "-in-neighborhood-") + "-applications";
const truncatedSearchUrl = termsUrl.replace("example%20retailers", "housing%20permits");

function truncatedPost(partnerSlug = longerPartnerSlug, headline = truncatedTitle) {
  return searchPost({
    slug: partnerSlug, link: `https://wzuu.com/2026/12/17/${partnerSlug}/`,
    title: { rendered: headline },
  });
}

test("Reuters requires the complete partner slug and headline when a long URL drops two words", async () => {
  const headline = "Example council reviews technical reports in neighborhood housing permits after voting";
  const full = headline.toLowerCase().replaceAll(" ", "-");
  const lookup = `https://wzuu.com/wp-json/wp/v2/posts?slug=${full}&per_page=2`;
  const post = truncatedPost(full, headline);
  for (const [posts, result] of [
    [[post], image],
    [[truncatedPost(full, headline.replace("voting", "debate"))], ""],
    [[truncatedPost(full.replace("-in-", "-"), headline)], ""],
    [[truncatedPost(full + "-today", headline)], ""],
    [[post, post], ""],
  ]) {
    const run = searchRun(posts, { expectedPartner: lookup });
    assert.equal(await run.resolve(truncatedArticle, headline), result);
    assert.equal(await run.resolve(truncatedArticle, headline, retryFields), result);
    assert.deepEqual(run.requests.map(request => request.url), [social, lookup]);
    assert.equal(run.articles, 0);
  }
});

test("Reuters verifies one trailing partner slug word with an exact revised headline", async () => {
  assert.equal(truncatedSlug.length, 70);
  const run = searchRun([truncatedPost()], { expectedPartner: truncatedSearchUrl });
  assert.equal(await run.resolve(truncatedArticle, truncatedTitle), image);
  assert.deepEqual(run.requests.map(request => request.url), [social, truncatedSearchUrl]);
  assert.equal(run.articles, 0);
});

test("Reuters rejects truncated slug results with an altered headline or permalink or multiple matches", async () => {
  const post = truncatedPost();
  const invalid = [
    [truncatedPost(longerPartnerSlug, truncatedTitle.replace("changes", "delays"))],
    [truncatedPost(longerPartnerSlug.replace("-reports-", "-recommendations-"))],
    [truncatedPost(longerPartnerSlug + "-today")],
    [post, { ...post, id: 98765 }],
  ];
  for (const posts of invalid) {
    const run = searchRun(posts, { expectedPartner: truncatedSearchUrl });
    assert.equal(await run.resolve(truncatedArticle, truncatedTitle), "");
    assert.deepEqual(run.requests.map(request => request.url), [social, truncatedSearchUrl]);
  }
});

test("Reuters still requires the full compacted slug for shorter URLs, separated terms, and summaries", async () => {
  const shorterSlug = truncatedSlug.replace("technical", "detailed");
  const separatedTitle = truncatedTitle.replace("housing permits", "housing and permits");
  const longSummary = `${truncatedTitle}. ${summary}`;
  const exactSearch = headline => searchUrl.replace(encodeURIComponent(rewrittenTitle), encodeURIComponent(headline));
  for (const [url, headline, post, expectedPartner] of [
    [
      truncatedArticle.replace(truncatedSlug, shorterSlug), truncatedTitle,
      truncatedPost(longerPartnerSlug.replace("technical", "detailed")), exactSearch(truncatedTitle),
    ],
    [
      truncatedArticle, separatedTitle,
      truncatedPost(longerPartnerSlug, separatedTitle), exactSearch(separatedTitle),
    ],
    [
      truncatedArticle, longSummary, truncatedPost(longerPartnerSlug, longerPartnerSlug.replaceAll("-", " ")),
      termsUrl.replace("example%20retailers", "example%20council"),
    ],
  ]) {
    const run = searchRun([post], { expectedPartner });
    assert.equal(await run.resolve(url, headline), "");
    assert.deepEqual(run.requests.map(request => request.url), [social, expectedPartner]);
  }
});

const changedLeadSlug = "directors-library-trustees-review-budget-delays-ahead-vote";
const changedLeadArticle = `https://www.reuters.com/world/example/${changedLeadSlug}-2026-12-18/`;
const changedLeadTitle = "Mayor says library faces budget delays, cites equipment failure";
const changedLeadPartnerSlug = changedLeadSlug.replace("directors-", "directors-of-");
const changedLeadPartnerTitle = "Library board confirms budget delays, blames equipment failure";
const changedLeadUrl = "https://wzuu.com/wp-json/wp/v2/posts?search=library%20budget&after=2026-12-17T00:00:00&before=2026-12-19T00:00:00&per_page=2";
const changedLeadImage = image.replace("T120000Z", "T030658Z");
const changedLeadLink = slug => `https://wzuu.com/2026/12/17/${slug}/`;
const changedLeadPost = searchPost({
  slug: changedLeadPartnerSlug, link: changedLeadLink(changedLeadPartnerSlug),
  title: { rendered: changedLeadPartnerTitle }, meta: { _thumbnail_url: changedLeadImage },
});

test("Reuters checks a changed lead with matching clause endings and caches the dated wire lookup", async () => {
  const run = searchRun([changedLeadPost], { expectedPartner: changedLeadUrl, budget: 2 });
  assert.equal(await run.resolve(changedLeadArticle, changedLeadTitle), changedLeadImage);
  assert.equal(await run.resolve(changedLeadArticle, changedLeadTitle), changedLeadImage);
  assert.deepEqual(run.requests.map(request => request.url), [social, changedLeadUrl]);
  assert.equal(run.articles, 0);
});

test("Reuters rejects a changed lead without the complete credited permalink, corroborating headline, and dated photo", async () => {
  const differentSlug = changedLeadPartnerSlug + "-later";
  const invalid = [
    { slug: differentSlug, link: changedLeadLink(differentSlug) },
    { date_gmt: "2026-12-19T03:06:58" },
    { author: 123 },
    { content: { rendered: "<p>EXAMPLE, Dec 18 - Details.</p>" } },
    { title: { rendered: changedLeadPartnerTitle.replace("Library", "Council") } },
    { title: { rendered: changedLeadPartnerTitle.replace("budget delays", "budget cuts") } },
    { title: { rendered: changedLeadPartnerTitle.replace("equipment failure", "funding cuts") } },
    { title: { rendered: changedLeadPartnerTitle.replace("board", "board, however,") } },
    { meta: { _thumbnail_url: changedLeadImage.replace("T030658Z", "T030659Z") } },
  ];
  const candidates = invalid.map(changes => [{ ...changedLeadPost, ...changes }]);
  candidates.push([changedLeadPost, { ...changedLeadPost, id: 67890 }]);
  for (const posts of candidates) {
    const run = searchRun(posts, { expectedPartner: changedLeadUrl });
    assert.equal(await run.resolve(changedLeadArticle, changedLeadTitle), "");
    assert.deepEqual(run.requests.map(request => request.url), [social, changedLeadUrl]);
    assert.equal(run.articles, 0);
  }
});

test("Reuters skips changed leads with insufficient permalink or headline evidence", async () => {
  const cases = [
    [changedLeadArticle.replace("-ahead-", "-"), changedLeadTitle],
    [changedLeadArticle, changedLeadTitle.replace("library", "council").replace("delays", "cuts")],
    [changedLeadArticle, changedLeadTitle.replace(",", " and")],
    [changedLeadArticle, changedLeadTitle.replace("says", "says, today")],
  ];
  for (const [url, headline] of cases) {
    const run = searchRun([changedLeadPost], { expectedPartner: changedLeadUrl });
    assert.equal(await run.resolve(url, headline), "");
    assert.deepEqual(run.requests, [expected[0]]);
    assert.equal(run.articles, 0);
  }
});

test("Reuters skips the changed-lead partner lookup if the official lookup fails or the budget is spent", async () => {
  for (const options of [{ feedStatus: 403 }, { budget: 1 }]) {
    const run = searchRun([changedLeadPost], { expectedPartner: changedLeadUrl, ...options });
    assert.equal(await run.resolve(changedLeadArticle, changedLeadTitle), "");
    assert.deepEqual(run.requests, [expected[0]]);
    assert.equal(run.articles, 0);
  }
});

test("Reuters keeps the compacted slug requirement for summaries and changed leads", async () => {
  for (const [headline, post] of [
    [summary, fromPost(fromPartnerSlug, { title: { rendered: fromPartnerSlug.replaceAll("-", " ") } })],
    ["Merchants say example retailers face budget delays, cite equipment failures", fromPost(fromPartnerSlug, {
      title: { rendered: "Officials confirm example retailers face budget delays, blame equipment failures" },
      meta: { _thumbnail_url: changedLeadImage },
    })],
  ]) {
    const run = searchRun([post], { expectedPartner: termsUrl });
    assert.equal(await run.resolve(fromArticle, headline), "");
    const completeArticle = fromArticle.replace("-financing-", "-financing-from-");
    assert.equal(await run.resolve(completeArticle, headline), post.meta._thumbnail_url);
    assert.deepEqual(run.requests.map(request => request.url), [social, termsUrl]);
    assert.equal(run.articles, 0);
  }
});

const noOverlapSlug = "peru-says-new-us-plan-would-hurt-rural-farmers";
const noOverlapArticle = rewrittenArticle.replace(originalSlug, noOverlapSlug);
const withTheSlug = noOverlapSlug.replace("-rural-farmers", "-the-rural-farmers");
const noOverlapTitle = "Peru warns it is ready for a return to trade talks with Brazil";
const noOverlapLookup = `https://wzuu.com/wp-json/wp/v2/posts?slug=${noOverlapSlug},${withTheSlug}&per_page=2`;
const noOverlapPost = (slug = noOverlapSlug, changes = {}) => searchPost({
  slug, link: `https://wzuu.com/2026/12/17/${slug}/`, title: { rendered: noOverlapTitle }, ...changes,
});

test("Reuters caches one WZUU lookup for either exact slug after a clean official miss", async () => {
  for (const slug of [noOverlapSlug, withTheSlug]) {
    const run = searchRun([noOverlapPost(slug)], { expectedPartner: noOverlapLookup });
    assert.equal(await run.resolve(noOverlapArticle, noOverlapTitle), image);
    assert.equal(await run.resolve(noOverlapArticle, noOverlapTitle), image);
    assert.deepEqual(run.requests.map(request => request.url), [social, noOverlapLookup]);
    assert.equal(run.articles, 0);
  }
});

test("Reuters rejects an inexact revised headline, unrelated permalink, or duplicate slug query result", async () => {
  for (const posts of [
    [noOverlapPost(withTheSlug, { title: { rendered: noOverlapTitle.replace("Brazil", "Chile") } })],
    [noOverlapPost(noOverlapSlug.replace("hurt", "help"))],
    [noOverlapPost(noOverlapSlug, { link: `https://wzuu.com/2026/12/17/${withTheSlug}/` })],
    [noOverlapPost(noOverlapSlug, { date_gmt: "2026-12-19T03:06:58" })],
    [noOverlapPost(), noOverlapPost(withTheSlug, { id: 67890 })],
  ]) {
    const run = searchRun(posts, { expectedPartner: noOverlapLookup });
    assert.equal(await run.resolve(noOverlapArticle, noOverlapTitle), "");
    assert.deepEqual(run.requests.map(request => request.url), [social, noOverlapLookup]);
    assert.equal(run.articles, 0);
  }
});

test("Reuters skips the two-slug lookup without the qualifying headline, slug, or budget", async () => {
  for (const [url, headline, options] of [
    [noOverlapArticle, noOverlapTitle.replace("Peru", "Chile")],
    [noOverlapArticle.replace("peru-", "us-"), noOverlapTitle.replace("Peru", "US")],
    [noOverlapArticle, noOverlapTitle.replace("Brazil", "São Paulo")],
    [noOverlapArticle, "Peru warns talks with Brazil could restart"],
    [noOverlapArticle.replace(noOverlapSlug, withTheSlug), noOverlapTitle],
    [noOverlapArticle.replace(noOverlapSlug, "peru-says-continental-tariffs-would-hurt-farmers"), noOverlapTitle],
    [noOverlapArticle, noOverlapTitle, { feedStatus: 429 }],
    [noOverlapArticle, noOverlapTitle, { budget: 1 }],
  ]) {
    const run = searchRun([noOverlapPost()], { expectedPartner: noOverlapLookup, ...options });
    assert.equal(await run.resolve(url, headline), "");
    assert.deepEqual(run.requests, [expected[0]]);
    assert.equal(run.articles, 0);
  }
});

const possessiveSlug = "rivertons-bus-agency-suspends-services-after-snow-storm";
const possessiveArticle = rewrittenArticle.replace(originalSlug, possessiveSlug);
const possessiveTitle = "Riverton halts local bus, shuttle and commuter rail services following blizzard.";
const possessivePartnerTitle = "Riverton suspends bus agency&#8217;s local services until Monday after snow storm";
const possessiveLink = slug => `https://wzuu.com/2026/12/17/${slug}/`;
const possessiveLookup = `https://wzuu.com/wp-json/wp/v2/posts?slug=${possessiveSlug}&per_page=2`;
const possessivePost = (changes = {}) => searchPost({
  slug: possessiveSlug, link: possessiveLink(possessiveSlug), title: { rendered: possessivePartnerTitle },
  meta: { _thumbnail_url: changedLeadImage }, ...changes,
});

test("Reuters caches one exact WZUU lookup for a possessive-subject rewrite after an official miss", async () => {
  const run = searchRun([possessivePost()], { expectedPartner: possessiveLookup });
  assert.equal(await run.resolve(possessiveArticle, possessiveTitle), changedLeadImage);
  assert.equal(await run.resolve(possessiveArticle, possessiveTitle), changedLeadImage);
  assert.deepEqual(run.requests.map(request => request.url), [social, possessiveLookup]);
  assert.equal(run.articles, 0);
});

test("Reuters rejects a possessive rewrite without exact permalink, timestamp, and corroborating headline", async () => {
  const variant = possessiveSlug.replace("-after-", "-after-a-");
  const invalid = [
    { slug: variant, link: possessiveLink(variant) },
    { link: possessiveLink(possessiveSlug).replace("/12/17/", "/12/18/") },
    { meta: { _thumbnail_url: changedLeadImage.replace("T030658Z", "T030659Z") } },
    { title: { rendered: possessivePartnerTitle.replace("Riverton suspends", "Fairview suspends shuttle and") } },
    { title: { rendered: possessivePartnerTitle.replace("local", "regional") } },
    { title: { rendered: possessivePartnerTitle.replace("after snow storm", "after snow storm today") } },
  ].map(changes => [possessivePost(changes)]);
  for (const posts of [...invalid, [possessivePost(), possessivePost({ id: 67890 })]]) {
    const run = searchRun(posts, { expectedPartner: possessiveLookup });
    assert.equal(await run.resolve(possessiveArticle, possessiveTitle), "");
    assert.deepEqual(run.requests.map(request => request.url), [social, possessiveLookup]);
    assert.equal(run.articles, 0);
  }
});

test("Reuters skips the possessive rewrite lookup after a failed official check or exhausted budget", async () => {
  for (const options of [{ feedStatus: 403 }, { budget: 1 }]) {
    const run = searchRun([possessivePost()], { expectedPartner: possessiveLookup, ...options });
    assert.equal(await run.resolve(possessiveArticle, possessiveTitle), "");
    assert.deepEqual(run.requests, [expected[0]]);
    assert.equal(run.articles, 0);
  }
});

const sourcesSlug = "example-council-publishes-revised-neighborhood-lending-library-safety-guidelines";
const sourcesArticle = rewrittenArticle.replace(originalSlug, sourcesSlug);
const sourcesTitle = "Example council publishes revised neighborhood lending library safety guidelines, sources say";
const sourcesPartnerSlug = sourcesSlug + "-sources-say";
const sourcesLink = slug => `https://wzuu.com/2026/12/17/${slug}/`;
const sourcesLookup = `https://wzuu.com/wp-json/wp/v2/posts?slug=${sourcesPartnerSlug}&per_page=2`;
const sourcesPost = (changes = {}) => searchPost({
  slug: sourcesPartnerSlug, link: sourcesLink(sourcesPartnerSlug), title: { rendered: sourcesTitle },
  meta: { _thumbnail_url: changedLeadImage }, ...changes,
});

test("Reuters caches one exact WZUU lookup for a long slug missing the sources say attribution", async () => {
  const run = searchRun([sourcesPost()], { expectedPartner: sourcesLookup });
  assert.equal(await run.resolve(sourcesArticle, sourcesTitle), changedLeadImage);
  assert.equal(await run.resolve(sourcesArticle, sourcesTitle + " -"), changedLeadImage);
  assert.deepEqual(run.requests.map(request => request.url), [social, sourcesLookup]);
  assert.equal(run.articles, 0);
});

test("Reuters rejects attribution matches with an altered headline, dated slug, image timestamp, or duplicate", async () => {
  const invalid = [
    { title: { rendered: sourcesTitle.replace("sources", "officials") } },
    { slug: sourcesSlug, link: sourcesLink(sourcesSlug) },
    { link: sourcesLink(sourcesPartnerSlug).replace("/12/17/", "/12/18/") },
    { meta: { _thumbnail_url: changedLeadImage.replace("T030658Z", "T030659Z") } },
  ].map(changes => [sourcesPost(changes)]);
  for (const posts of [...invalid, [sourcesPost(), sourcesPost({ id: 67890 })]]) {
    const run = searchRun(posts, { expectedPartner: sourcesLookup });
    assert.equal(await run.resolve(sourcesArticle, sourcesTitle + " -"), "");
    assert.deepEqual(run.requests.map(request => request.url), [social, sourcesLookup]);
    assert.equal(run.articles, 0);
  }
});

const usNewsArticle = `https://www.usnews.com/news/world/articles/2026-12-28/${retrySlug}`;
const usNewsRequests = [{ url: retryUrl, method: "GET" }];
const usNewsRun = (posts = [retryPost()], options = {}) => searchRun(posts, { expectedPartner: retryUrl, budget: 1, ...options });

test("U.S. News caches one exact WZUU lookup and shares the Reuters publisher budget", async () => {
  const run = usNewsRun();
  assert.equal(publisherBudgetUrl(usNewsArticle), "https://www.reuters.com");
  assert.equal(await run.resolve(usNewsArticle, retryTitle.toUpperCase(), { sub: "worldnews" }), retryImage);
  assert.equal(await run.resolve(usNewsArticle, retryTitle), retryImage);
  assert.deepEqual(run.requests, usNewsRequests);
  assert.equal(run.articles, 0);
});

test("U.S. News rejects incomplete or malformed story identity before requesting WZUU", async () => {
  for (const [url, headline] of [
    [usNewsArticle.replace("2026-12-28", "bad-date"), retryTitle],
    [usNewsArticle + "%2Fextra", retryTitle],
    [usNewsArticle.replace(retrySlug, "town-board-votes-on-new-road"), "Town board votes on new road"],
    [usNewsArticle, "Council approved library funding"],
    [usNewsArticle.replace("approved-", ""), retryTitle],
  ]) {
    const run = usNewsRun();
    assert.equal(await run.resolve(url, headline), "");
    assert.deepEqual(run.requests, []);
    assert.equal(run.articles, 0);
  }
});

test("U.S. News requires one exact credited wire post and its timestamped image", async () => {
  const invalid = [
    { slug: retrySlug + "-updated" },
    { title: { rendered: retryTitle.replace("approved", "rejected") } },
    { title: { rendered: retryTitle.replace(",", "") } },
    { author: 123 },
    { content: { rendered: "<p>WASHINGTON, Dec 28 - Details.</p>" } },
    { date_gmt: "2026-12-29T16:48:18" },
    { link: retryPartner.replace("/12/28/", "/12/29/") },
    { meta: { _thumbnail_url: retryImage.replace("T164818Z", "T164819Z") } },
  ].map(changes => [retryPost(changes)]);
  for (const posts of [[], ...invalid, [retryPost(), retryPost({ id: 67890 })]]) {
    const run = usNewsRun(posts);
    assert.equal(await run.resolve(usNewsArticle, retryTitle), "");
    assert.deepEqual(run.requests, usNewsRequests);
    assert.equal(run.articles, 0);
  }
});

test("U.S. News stops on exhausted budget or a failed WZUU lookup", async () => {
  for (const options of [{ budget: 0 }, { status: 403 }, { status: 429 }, { status: 302, location: retryUrl }, { body: "invalid" }]) {
    const run = usNewsRun(undefined, options);
    assert.equal(await run.resolve(usNewsArticle, retryTitle), "");
    assert.equal(await run.resolve(usNewsArticle, retryTitle), "");
    assert.deepEqual(run.requests, options.budget === 0 ? [] : usNewsRequests);
    assert.equal(run.articles, 0);
  }
});
