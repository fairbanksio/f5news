const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const feed = "https://rss.politico.com/white-house.xml";
const article = "https://www.politico.com/news/2026/12/21/sample-story-01234567";
const cover = "https://static.politico.com/ab/cd/0123456789abcdef0123456789ab/sample.jpg";
const headers = (values = {}) => ({ get: name => values[name.toLowerCase()] || null });
const media = (url = cover, thumbnail = url, type = "image/jpeg") =>
  `<media:content type="${type}" url="${url}"><media:thumbnail url="${thumbnail}" /></media:content>`;
const item = (link = article, content = media()) => `<item><link>${link}</link>${content}</item>`;
const response = content => ({
  ok: true, status: 200, headers: headers({ "content-type": "application/rss+xml" }),
  body: Readable.from([`<rss xmlns:media="http://search.yahoo.com/mrss/"><channel>${content}</channel></rss>`]),
});
const optionsFor = fetchImpl => ({
  publisherOnly: true, allowRssFallback: false, maxTransientRetries: 0,
  takePublisherRequest: () => true,
  fetchArticleImageImpl: async () => "unexpected article fallback",
  resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
  fetchImpl,
});

test("Politico scheduled covers share one cached feed request and ignore article queries", async () => {
  const requests = [];
  let charges = 0;
  const options = {
    ...optionsFor(async url => { requests.push(url); return response(item()); }),
    takePublisherRequest: () => { charges += 1; return charges <= 1; },
  };
  assert.deepEqual(await Promise.all([
    imageSource({ url: article + "?utm_source=share" }, options),
    imageSource({ url: article + "?ref=other" }, options),
  ]), [cover, cover]);
  assert.equal(await imageSource({ url: article.replace("sample-story", "different-story") }, options), "");
  assert.deepEqual(requests, [feed]);
  assert.equal(charges, 1);
});

test("Politico rejects unsafe, foreign, ambiguous, generic, and fake feed media without article fallback", async t => {
  const cases = {
    "foreign image": item(article, media("https://foreign.example/sample.jpg")),
    "unsafe image": item(article, media(cover.replace("https:", "http:"))),
    "foreign image host suffix": item(article, media(cover.replace("static.politico.com", "static.politico.com.example.org"))),
    "unsafe image credentials": item(article, media(cover.replace("https://", "https://user@"))),
    "invalid image path": item(article, media(cover.replace("0123456789abcdef0123456789ab", "01234567"))),
    "mismatched thumbnail": item(article, media(cover, cover.replace("sample.jpg", "other.jpg"))),
    "missing thumbnail": item(article, `<media:content type="image/jpeg" url="${cover}" />`),
    "wrong media type": item(article, media(cover, cover, "image/png")),
    "duplicate media": item(article, media() + media()),
    "duplicate item": item() + item(),
    "duplicate link": item(article, `<link>${article}</link>` + media()),
    "generic graphic": item(article, media(cover.replace("sample.jpg", "politico-cms-shared-graphic-1120x629.jpg"))),
    "CDATA media": item(article, `<description><![CDATA[${media()}]]></description>`),
    "CDATA item": `<description><![CDATA[${item()}]]></description>`,
    "foreign article": item(article.replace("www.politico.com", "www.politico.com.example.org")),
    "different path": item(article.replace("01234567", "01234568")),
  };
  for (const [name, content] of Object.entries(cases)) {
    await t.test(name, async () => {
      const requests = [];
      const options = optionsFor(async url => { requests.push(url); return response(content); });
      assert.equal(await imageSource({ url: article }, options), "");
      assert.deepEqual(requests, [feed]);
    });
  }
});

const sectionCheck = { url: article, thumbnailQualityCheckedAt: new Date("2026-12-21T01:05:00Z") };
const defenseFeed = "https://rss.politico.com/defense.xml";
const technologyFeed = "https://rss.politico.com/technology.xml";
const tradeFeed = "https://rss.politico.com/trade.xml";
const congressFeed = "https://rss.politico.com/congress.xml";
const tradeArticle = article.replace("sample-story", "trade-talks-resume");
const tariffArticle = article.replace("sample-story-01234567", "lawmakers-debate-tariff-01234568");
const tariffsArticle = article.replace("sample-story-01234567", "lawmakers-debate-tariffs-01234569");
const aiArticle = article.replace("sample-story", "lawmakers-debate-ai-rules");
const artificialIntelligenceArticle = article.replace("sample-story-01234567", "artificial-intelligence-hearing-01234568");
const congressArticle = article.replace("sample-story", "congress-returns");
const pentagonArticle = article.replace("sample-story", "pentagon-releases-defense-report");
const png = cover.replace("sample.jpg", "illustration.png");
const getty = cover.replace("sample.jpg", "https-delivery-gettyimages.com/downloads/123456");
const credited = media(getty, getty, "application/octet-stream").replace("<media:thumbnail",
  '<media:credit scheme="urn:ebu">Photographer/Getty Images</media:credit><media:thumbnail');

for (const [sub, section, content, expected] of [
  ["politics", "politics-news", media(png, png, "image/png"), png],
  ["worldnews", "defense", credited, getty],
]) {
  test(`Politico ${sub} can switch to one cached section feed on a later check`, async () => {
    const requests = [];
    const options = optionsFor(async url => {
      requests.push(url);
      return response(item(article, content));
    });
    let charges = 0;
    options.takePublisherRequest = () => ++charges <= 1;
    const query = { ...sectionCheck, sub };
    assert.equal(await imageSource({ ...query, url: article + "?ref=share" }, options), expected);
    assert.equal(await imageSource({ ...query, url: article.replace("sample-story", "other") }, options), "");
    assert.equal(await imageSource(query, options), expected);
    assert.deepEqual(requests, [`https://rss.politico.com/${section}.xml`]);
    assert.equal(charges, 1);
  });
}

test("Politico keeps White House on first checks and alternate retries", async () => {
  const requests = [];
  const options = optionsFor(async url => {
    requests.push(url);
    return response(item());
  });
  const query = { url: article, sub: "politics" };
  assert.equal(await imageSource(query, options), cover);
  assert.equal(await imageSource({ ...query, thumbnailQualityCheckedAt: new Date("2026-12-21T02:00:00Z") }, options), cover);
  assert.deepEqual(requests, [feed]);
});

test("Politico Pentagon stories in Politics and World News share one exact-path Defense lookup", async () => {
  const requests = [];
  let charges = 0;
  const options = {
    ...optionsFor(async url => { requests.push(url); return response(item(pentagonArticle)); }),
    takePublisherRequest: () => ++charges <= 1,
  };
  const query = { url: pentagonArticle, sub: "worldnews" };
  const retry = { thumbnailQualityCheckedAt: new Date("2026-12-21T02:05:00Z") };
  assert.equal(await imageSource({ ...query, url: pentagonArticle + "?ref=share" }, options), cover);
  assert.equal(await imageSource({ ...query, sub: "politics" }, options), cover);
  assert.equal(await imageSource({ ...query, ...retry }, options), cover);
  assert.equal(await imageSource({ ...query, url: pentagonArticle.replace("01234567", "01234568") }, options), "");
  assert.deepEqual(requests, [defenseFeed]);
  assert.equal(charges, 1);
});

test("Politico limits Defense preference to whole Pentagon slug terms and retains White House retries", async () => {
  const substring = pentagonArticle.replace("pentagon-", "pentagonal-");
  const requests = [];
  const options = optionsFor(async url => {
    requests.push(url);
    return response(item(pentagonArticle) + item(substring) + item());
  });
  for (const query of [
    { ...sectionCheck, url: pentagonArticle, sub: "worldnews" },
    { url: pentagonArticle, sub: "news" },
    { url: pentagonArticle, sub: "politics", thumbnailQualityCheckedAt: new Date("2026-12-21T02:05:00Z") },
    { url: substring, sub: "worldnews" },
    { url: article + "?topic=pentagon", sub: "worldnews" },
  ]) {
    assert.equal(await imageSource(query, options), cover);
  }
  assert.deepEqual(requests, [feed]);
});

test("Politico Politics AI articles share one exact-path Technology feed request", async () => {
  const requests = [];
  let charges = 0;
  const title = "Lawmakers Debate AI Rules";
  const options = {
    ...optionsFor(async url => {
      requests.push(url);
      return response(item(aiArticle, `<title>${title}</title>${media()}`) + item(artificialIntelligenceArticle));
    }),
    takePublisherRequest: () => ++charges <= 1,
  };
  const query = { url: aiArticle, sub: "politics", title };
  const retry = { thumbnailQualityCheckedAt: new Date("2026-12-21T03:05:00Z") };
  assert.deepEqual(await Promise.all([
    imageSource({ ...query, url: aiArticle + "?ref=share" }, options),
    imageSource({ ...query, ...retry }, options),
    imageSource({ ...query, url: artificialIntelligenceArticle }, options),
    imageSource({ ...query, ...retry, url: artificialIntelligenceArticle }, options),
  ]), [cover, cover, cover, cover]);
  for (const url of [aiArticle.replace("01234567", "01234569"), aiArticle.replace("debate", "discuss")]) {
    assert.equal(await imageSource({ ...query, url }, options), "");
  }
  assert.deepEqual(requests, [technologyFeed]);
  assert.equal(charges, 1);
});

test("Politico Politics AI retries retain Politics News and White House coverage", async () => {
  const requests = [];
  const options = optionsFor(async url => {
    requests.push(url);
    return response(item(aiArticle));
  });
  assert.equal(await imageSource({ ...sectionCheck, url: aiArticle, sub: "politics" }, options), cover);
  assert.equal(await imageSource({
    url: aiArticle, sub: "politics", thumbnailQualityCheckedAt: new Date("2026-12-21T02:00:00Z"),
  }, options), cover);
  assert.deepEqual(requests, ["https://rss.politico.com/politics-news.xml", feed]);
});

test("Politico Politics trade articles share one exact-path Trade feed request", async () => {
  const requests = [];
  let charges = 0;
  const options = {
    ...optionsFor(async url => {
      requests.push(url);
      return response(item(tradeArticle) + item(tariffArticle) + item(tariffsArticle));
    }),
    takePublisherRequest: () => ++charges <= 1,
  };
  const query = { url: tradeArticle, sub: "politics" };
  assert.deepEqual(await Promise.all([
    imageSource({ ...query, url: tradeArticle + "?ref=share" }, options),
    imageSource({ ...query, url: tariffArticle }, options),
    imageSource({ ...query, url: tariffsArticle }, options),
    imageSource({ ...query, thumbnailQualityCheckedAt: new Date("2026-12-21T03:05:00Z") }, options),
  ]), [cover, cover, cover, cover]);
  assert.equal(await imageSource({ ...query, url: tradeArticle.replace("01234567", "01234570") }, options), "");
  assert.deepEqual(requests, [tradeFeed]);
  assert.equal(charges, 1);
});

test("Politico Politics trade retries rotate through Politics News and White House and keep AI precedence", async () => {
  const aiTradeArticle = tradeArticle.replace("trade-talks", "ai-trade-talks");
  const requests = [];
  const options = optionsFor(async url => {
    requests.push(url);
    return response(item(tradeArticle) + item(aiTradeArticle));
  });
  const query = { url: tradeArticle, sub: "politics" };
  assert.equal(await imageSource({ ...sectionCheck, ...query }, options), cover);
  assert.equal(await imageSource({
    ...query, thumbnailQualityCheckedAt: new Date("2026-12-21T02:00:00Z"),
  }, options), cover);
  assert.equal(await imageSource({ ...query, url: aiTradeArticle }, options), cover);
  assert.deepEqual(requests, ["https://rss.politico.com/politics-news.xml", feed, technologyFeed]);
});

test("Politico Politics Congress articles share one exact-path Congress feed request", async () => {
  const otherCongressArticles = [
    "senate-votes", "states-debate-medicaid-funding", "house-democrats-meet",
    "house-republicans-meet", "house-gop-meets",
  ].map(slug => article.replace("sample-story", slug));
  const genericArticle = article.replace("sample-story", "senate-hearing");
  const requests = [];
  let charges = 0;
  const options = {
    ...optionsFor(async url => {
      requests.push(url);
      return response([congressArticle, ...otherCongressArticles].map(url => item(url)).join("") +
        item(genericArticle, media(cover.replace("sample.jpg", "politico-cms-shared-graphic-1120x629.jpg"))));
    }),
    takePublisherRequest: () => ++charges <= 1,
  };
  const query = { url: congressArticle, sub: "politics" };
  const hits = await Promise.all([
    imageSource({ ...query, url: congressArticle + "?ref=share" }, options),
    imageSource({ ...query, thumbnailQualityCheckedAt: new Date("2026-12-21T03:05:00Z") }, options),
    ...otherCongressArticles.map(url => imageSource({ ...query, url }, options)),
  ]);
  assert.deepEqual(hits, Array(7).fill(cover));
  assert.equal(await imageSource({ ...query, url: congressArticle.replace("01234567", "01234568") }, options), "");
  assert.equal(await imageSource({ ...query, url: genericArticle }, options), "");
  assert.deepEqual(requests, [congressFeed]);
  assert.equal(charges, 1);
});

test("Politico Politics Congress retries rotate through Politics News and White House and keep AI and Trade precedence", async () => {
  const aiTradeCongressArticle = article.replace("sample-story", "senate-ai-trade-talks");
  const tradeCongressArticle = article.replace("sample-story", "senate-trade-talks");
  const requests = [];
  const options = optionsFor(async url => {
    requests.push(url);
    return response(item(congressArticle) + item(aiTradeCongressArticle) + item(tradeCongressArticle));
  });
  const query = { url: congressArticle, sub: "politics" };
  assert.equal(await imageSource({ ...sectionCheck, ...query }, options), cover);
  assert.equal(await imageSource({
    ...query, thumbnailQualityCheckedAt: new Date("2026-12-21T02:00:00Z"),
  }, options), cover);
  assert.equal(await imageSource({ ...query, url: aiTradeCongressArticle }, options), cover);
  assert.equal(await imageSource({ ...query, url: tradeCongressArticle }, options), cover);
  assert.deepEqual(requests, ["https://rss.politico.com/politics-news.xml", feed, technologyFeed, tradeFeed]);
});

test("Politico keeps unrelated articles on their existing feeds", async () => {
  const saidArticle = article.replace("sample-story", "governor-said-so");
  const unrelatedTradeArticle = article.replace("sample-story", "traders-enter-duty-free-zone");
  const unrelatedCongressArticle = article.replace("sample-story", "candidates-attend-congressional-forum");
  const whiteHouseArticle = article.replace("sample-story", "white-house-democrats-meet");
  const requests = [];
  const options = optionsFor(async url => {
    requests.push(url);
    return response([
      aiArticle, saidArticle, tradeArticle, unrelatedTradeArticle, congressArticle, unrelatedCongressArticle, whiteHouseArticle,
    ].map(url => item(url)).join(""));
  });
  assert.equal(await imageSource({ ...sectionCheck, url: aiArticle, sub: "news" }, options), cover);
  const saidQuery = { url: saidArticle, sub: "politics", title: "Governor Said So About AI" };
  assert.equal(await imageSource(saidQuery, options), cover);
  assert.equal(await imageSource({ ...sectionCheck, url: tradeArticle, sub: "news" }, options), cover);
  assert.equal(await imageSource({
    url: unrelatedTradeArticle + "?topic=tariff", sub: "politics", title: "Trade and Tariffs",
  }, options), cover);
  assert.equal(await imageSource({
    url: unrelatedCongressArticle + "?topic=senate", sub: "politics", title: "Senate and Congress",
  }, options), cover);
  assert.equal(await imageSource({ url: whiteHouseArticle, sub: "politics" }, options), cover);
  assert.equal(await imageSource({ ...sectionCheck, url: congressArticle, sub: "news" }, options), cover);
  assert.equal(await imageSource({ ...sectionCheck, ...saidQuery }, options), cover);
  assert.deepEqual(requests, [feed, "https://rss.politico.com/politics-news.xml"]);
});

test("Politico stops on budget denial or throttling for a section feed", async () => {
  const requests = [];
  const options = optionsFor(async url => {
    requests.push(url);
    return { ok: false, status: 429, headers: headers(), body: Readable.from([]) };
  });
  const query = { url: aiArticle, sub: "politics" };
  assert.equal(await imageSource(query, { ...options, takePublisherRequest: () => false }), "");
  assert.deepEqual(requests, []);
  assert.equal(await imageSource(query, options), "");
  assert.deepEqual(requests, [technologyFeed]);
});

test("Politico rejects unverified binary assets and mismatched graphics", async () => {
  for (const candidate of [
    media(getty, getty, "application/octet-stream"),
    credited.replaceAll("gettyimages.com", "gettyimages.com.example.org"),
    credited.replaceAll("123456", "123456.jpg"),
    credited.replace("Getty Images", "Another agency"),
    media(png, cover, "image/png"),
    media(png, png, "image/jpeg"),
    media(cover, cover, "application/octet-stream"),
  ]) {
    const options = optionsFor(async () => response(item(article, candidate)));
    assert.equal(await imageSource({ ...sectionCheck, sub: "worldnews" }, options), "");
  }
});
