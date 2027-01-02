const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const test = require("node:test");
const { imageSource, publisherBudgetUrl } = require("./imageSource");
const { rssFixture } = require("./test-fixtures/rss.test.helpers");

const apUs = "https://flipboard.com/@associatedpress/u.s.-news-lhl4uphvz.rss";
const apFeed = "https://flipboard.com/@associatedpress/health-l59qepnvz.rss";
const apTop = "https://flipboard.com/@associatedpress/top-stories-u7govdf1z.rss";
const apBusiness = "https://flipboard.com/@associatedpress/business-and-finance-pbj3bpclz.rss";
const apPolitics = "https://flipboard.com/@associatedpress/politics-h8vn14lnz.rss";
const apSports = "https://flipboard.com/@associatedpress/sports-uv5v9mtcz.rss";
const scmpFeed = "https://www.scmp.com/rss/5/feed/";
const apStory = "https://apnews.com/article/dengue-update-91138957e88833c03ef09dc1ba7c5d7c";
const scmpStory = "https://www.scmp.com/news/world/united-states-canada/article/3377812/senate-funding-update";
const apImage = "https://ic-cdn.flipboard.com/apnews.com/image/_xlarge.jpeg";
const scmpImage = "https://cdn.i-scmp.com/sites/default/files/styles/1280x720/public/cover.jpg?itok=test&v=1";
const item = (link, images) => `<item><link>${link}</link>${images}</item>`;
const media = (url, width) => `<media:content url="${url}" medium="image" width="${width}" />`;
const xml = (items, namespace) => ({
  ok: true, status: 200, headers: { get: name => name === "content-type" ? "application/rss+xml" : null },
  body: Readable.from([`<rss xmlns:media="${namespace}"><channel>${items}</channel></rss>`]),
});
const scheduled = {
  publisherOnly: true, maxTransientRetries: 0, maxRedirects: 1,
  resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
};

test("AP US News uses one lookup for exact hits and keeps cached covers after a Health miss", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 21, 1) });
  const requests = [];
  const another = apStory.replace("dengue-update", "different-story").replace("9113", "7331");
  const options = {
    ...scheduled,
    takePublisherRequest: () => requests.length < 2,
    fetchImpl: async (url, request) => {
      requests.push(url);
      assert.equal(request.redirect, "manual");
      return xml(url === apUs ? item(another + "?utm_source=flipboard", media(apImage, 1200)) : "",
        "http://search.yahoo.com/mrss/");
    },
  };
  assert.equal(await imageSource({ sub: "news", url: another }, options), apImage);
  assert.deepEqual(requests, [apUs]);
  assert.equal(await imageSource({ sub: "news", url: apStory }, options), "");
  assert.equal(await imageSource({ sub: "news", url: another + "?ref=share" }, options), apImage);
  assert.deepEqual(requests, [apUs, apFeed]);
});

test("AP Health matches the exact News post and accepts only the AP image on Flipboard", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 21, 1) });
  let remaining = 2;
  const requests = [];
  const options = {
    ...scheduled,
    takePublisherRequest: () => remaining > 0 && Boolean(remaining--),
    fetchImpl: async url => {
      requests.push(url);
      if (url === apUs) return xml("", "http://search.yahoo.com/mrss/");
      return xml(item(apStory + "?utm_source=flipboard",
        media(apImage, 1200) + media(apImage.replace("/apnews.com/", "/other.com/"), 2000) +
        media("https://preview.redd.it/image.jpg", 2400)), "http://search.yahoo.com/mrss/");
    },
  };
  assert.equal(await imageSource({ sub: "news", url: apStory }, options), apImage);
  assert.equal(await imageSource({ sub: "news", url: apStory + "?ref=sample" }, options), apImage);
  assert.equal(await imageSource({ sub: "news", url: apStory.replace("dengue-update", "other") }, options), "");
  assert.deepEqual(requests, [apUs, apFeed]);

  const articles = [];
  assert.equal(await imageSource({ sub: "politics", url: apStory }, {
    ...options, fetchArticleImageImpl: async url => { articles.push(url); return ""; },
  }), "");
  assert.deepEqual(articles, [apStory]);
  assert.deepEqual(requests, [apUs, apFeed]);
});

test("AP Politics uses its own magazine and reuses exact AP matches within the budget", async () => {
  const article = "https://apnews.com/article/another-update-0123456789abcdef0123456789abcdef";
  let budget = 1;
  const requests = [];
  const options = {
    ...scheduled,
    takePublisherRequest: () => budget > 0 && Boolean(budget--),
    fetchImpl: async url => {
      requests.push(url);
      return xml(item(article + "?utm_source=flipboard&amp;utm_content=AssociatedPress%2Fmagazine%2FPolitics",
        media(apImage, 1200) + media(apImage.replace("/apnews.com/", "/other.com/"), 1600)),
      "http://search.yahoo.com/mrss/");
    },
  };
  assert.equal(await imageSource({ sub: "politics", url: article }, options), apImage);
  assert.equal(await imageSource({ sub: "politics", url: article + "?ref=test" }, options), apImage);
  assert.equal(await imageSource({ sub: "politics", url: apStory }, options), "");
  assert.equal(await imageSource({ sub: "news", url: article }, options), "");
  assert.deepEqual(requests, [apPolitics]);
});

test("AP World News shares Top Stories across exact matches and skips article requests on misses", async () => {
  const other = apStory.replace("dengue-update-9113", "example-1234");
  const photo = apImage.replace("/image/", "/other/");
  const requests = [];
  const options = {
    ...scheduled,
    takePublisherRequest: () => requests.length < 2,
    fetchImpl: async url => {
      requests.push(url);
      return xml(item(apStory + "?utm_source=flipboard", media(apImage, 1200)) +
        item(other, media(photo, 1200)), "http://search.yahoo.com/mrss/");
    },
    fetchArticleImageImpl: async url => { requests.push(url); return ""; },
  };
  const cover = url => imageSource({ sub: "worldnews", url }, options);
  assert.equal(await cover(apStory.replace("dengue-update", "unrelated")), "");
  assert.equal(await cover(apStory + "?ref=share"), apImage);
  assert.equal(await cover(other), photo);
  assert.deepEqual(requests, ["https://flipboard.com/@associatedpress/top-stories-u7govdf1z.rss"]);
});

test("AP News uses cached Top Stories after a US News miss on its rotation", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 21, 3) });
  const requests = [];
  const options = {
    ...scheduled,
    takePublisherRequest: () => requests.length < 2,
    fetchImpl: async url => {
      requests.push(url);
      return xml(url === apTop ? item(apStory, media(apImage, 1200)) : "",
        "http://search.yahoo.com/mrss/");
    },
    fetchArticleImageImpl: async () => "unexpected article fallback",
  };
  assert.equal(await imageSource({ sub: "worldnews", url: apStory }, options), apImage);
  assert.equal(await imageSource({ sub: "news", url: apStory + "?ref=share" }, options), apImage);
  assert.equal(await imageSource({ sub: "news", url: apStory.replace("dengue-update", "unrelated") }, options), "");
  assert.deepEqual(requests, [apTop, apUs]);
});

test("AP News shares Business covers across exact matches within two lookups", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 21, 23) });
  const requests = [];
  const story = apStory.replace("dengue-update", "company-merger");
  const options = {
    ...scheduled,
    takePublisherRequest: () => requests.length < 2,
    fetchImpl: async url => {
      requests.push(url);
      return xml(url === apBusiness ? item(story + "?utm_source=flipboard", media(apImage, 1200)) : "",
        "http://search.yahoo.com/mrss/");
    },
    fetchArticleImageImpl: async url => { requests.push(url); return ""; },
  };
  const cover = url => imageSource({ sub: "news", url }, options);
  assert.equal(await cover(story.replace("9113", "7331")), "");
  assert.equal(await cover(story), apImage);
  assert.equal(await cover(story + "?ref=share"), apImage);
  assert.deepEqual(requests, [apUs, apBusiness]);
});

test("AP News uses Sports after a U.S. News miss and shares exact matches within two lookups", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 21, 1) });
  const stories = ["nba-schedule", "world-handball-final", "winter-olympics"].map((slug, index) =>
    apStory.replace("dengue-update-9113", `${slug}-${8113 + index}`));
  const requests = [];
  const options = {
    ...scheduled,
    takePublisherRequest: () => requests.length < 2,
    fetchImpl: async url => {
      requests.push(url);
      const items = url === apSports ? stories.map(story =>
        item(story + "?utm_source=flipboard", media(apImage, 1200))).join("") : "";
      return xml(items, "http://search.yahoo.com/mrss/");
    },
    fetchArticleImageImpl: async () => "unexpected article fallback",
  };
  const cover = url => imageSource({ sub: "news", url }, options);
  assert.equal(await cover(stories[0].replace("8113", "9113")), "");
  for (const story of stories) assert.equal(await cover(story + "?ref=share"), apImage);
  assert.equal(await imageSource({
    sub: "worldnews", url: stories[2], thumbnailQualityCheckedAt: new Date(Date.UTC(2026, 11, 21)),
  }, options), apImage);
  assert.deepEqual(requests, [apUs, apSports]);
});

test("AP Sports declines conflicting photos for the same article", async () => {
  const url = apStory.replace("dengue-update", "nba-finals");
  const conflict = item(url, media(apImage, 599)) + item(url, media(apImage.replace("image/", "other/"), 1200));
  assert.equal(await imageSource({ url, sub: "news" }, {
    ...scheduled, takePublisherRequest: () => true,
    fetchImpl: async feed => xml(feed === apSports ? conflict : "", "http://search.yahoo.com/mrss/"),
  }), "");
});

test("AP News retries use the regular rotation even for sports stories", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 21, 1) });
  const story = apStory.replace("dengue-update", "nba-schedule");
  const requests = [];
  const options = {
    ...scheduled,
    takePublisherRequest: () => requests.length < 2,
    fetchImpl: async url => {
      requests.push(url);
      return xml(url === apFeed ? item(story, media(apImage, 1200)) : "", "http://search.yahoo.com/mrss/");
    },
  };
  assert.equal(await imageSource({ sub: "news", url: story, thumbnailQualityCheckedAt: new Date(Date.UTC(2026, 11, 21)) }, options), apImage);
  assert.deepEqual(requests, [apUs, apFeed]);
});

test("AP World News starts with Top Stories and substitutes Sports on even-hour retries", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 21, 3) });
  const story = apStory.replace("dengue-update", "world-handball-final");
  const apBluesky = "https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=apnews.com&limit=50&filter=posts_no_replies";
  const requests = [];
  let remaining;
  const options = {
    ...scheduled,
    takePublisherRequest: () => remaining-- > 0,
    fetchImpl: async url => {
      requests.push(url);
      if (url === apBluesky) {
        return { ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
          text: async () => JSON.stringify({ feed: [] }) };
      }
      return xml(url === apSports ? item(story, media(apImage, 1200)) : "", "http://search.yahoo.com/mrss/");
    },
    fetchArticleImageImpl: async () => "unexpected article fallback",
  };
  const cover = (url, thumbnailQualityCheckedAt) => {
    remaining = 1;
    return imageSource({ sub: "worldnews", url, thumbnailQualityCheckedAt }, options);
  };
  const even = new Date(Date.UTC(2026, 11, 21, 2));
  const odd = new Date(Date.UTC(2026, 11, 21, 1));
  assert.equal(await cover(story), "");
  assert.equal(await cover(story, odd), "");
  assert.equal(await cover(story.replace("9113", "7331"), even), "");
  assert.equal(await cover(story + "?ref=share", even), apImage);
  assert.deepEqual(requests, [apTop, apBluesky, apSports]);
});

test("AP News stops without article requests when feeds miss or requests are restricted", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 21, 1) });
  const sportsStory = apStory.replace("dengue-update", "winter-olympics");
  for (const scenario of ["miss", "denied", "second denied", "429", "failure"]) {
    await t.test(scenario, async () => {
      const requests = [];
      const expected = scenario === "denied" ? [] : scenario === "miss" ? [apUs, apFeed] : [apUs];
      const options = {
        ...scheduled,
        takePublisherRequest: () => scenario !== "denied" &&
          (scenario !== "second denied" || requests.length === 0),
        fetchImpl: async url => {
          requests.push(url);
          if (scenario === "failure") throw new Error("Synthetic feed failure");
          if (scenario === "429") return { ok: false, status: 429, headers: { get: () => null } };
          return xml("", "http://search.yahoo.com/mrss/");
        },
        fetchArticleImageImpl: async () => "unexpected article fallback",
      };
      const url = scenario === "429" || scenario === "second denied" ? sportsStory : apStory;
      assert.equal(await imageSource({ sub: "news", url }, options), "");
      assert.deepEqual(requests, expected);
    });
  }
});

test("SCMP China matches the full story path and skips article requests on misses", async () => {
  const story = "https://www.scmp.com/news/china/diplomacy/article/1234567/example-story";
  const cover = media(scmpImage.replace("&", "&amp;"), 4095);
  const duplicate = story + "-update";
  const requests = [];
  let remaining = 2;
  const options = {
    ...scheduled,
    takePublisherRequest: () => remaining > 0 && Boolean(remaining--),
    fetchImpl: async url => {
      requests.push(url);
      return xml(item(story, cover) + item(duplicate, cover) + item(duplicate, ""),
        "http://www.rssboard.org/media-rss");
    },
    fetchArticleImageImpl: async url => { requests.push(url); return ""; },
  };
  const resolve = url => imageSource({ sub: "worldnews", url }, options);
  assert.equal(await resolve(story + "?module=top_story&pgtype=homepage"), scmpImage);
  assert.equal(await resolve(story), scmpImage);
  assert.equal(await resolve(story + "-other"), "");
  assert.equal(await resolve(duplicate), "");
  assert.deepEqual(requests, ["https://www.scmp.com/rss/4/feed/"]);
  assert.equal(remaining, 1);
});

test("SCMP China Economy uses its own cached feed and rejects duplicate paths", async () => {
  const article = "https://www.scmp.com/economy/china-economy/article/1234567/example-story";
  const feed = "https://www.scmp.com/rss/318421/feed/";
  const entry = item(article, media(scmpImage.replace("&", "&amp;"), 2560));
  const { setup, assertMiss } = rssFixture({ article, feed, items: entry });
  const run = setup({ budget: 2 });
  assert.equal(await run.resolve(article + "?module=top_story"), scmpImage);
  assert.equal(await run.resolve(), scmpImage);
  assert.equal(await run.resolve(article + "-unrelated"), "");
  assert.deepEqual(run.requests, [feed]);
  await assertMiss({ items: entry + entry });
});

test("SCMP World uses the final RSS endpoint and keeps its transformed publisher image", async () => {
  let remaining = 1;
  const requests = [];
  const options = {
    ...scheduled,
    takePublisherRequest: () => remaining > 0 && Boolean(remaining--),
    fetchImpl: async (url, request) => {
      requests.push(url);
      assert.equal(request.redirect, "manual");
      return xml(item(scmpStory, media(scmpImage.replace("&", "&amp;"), 4095)), "http://www.rssboard.org/media-rss");
    },
  };
  assert.equal(await imageSource({ sub: "politics", url: scmpStory + "/" }, options), scmpImage);
  assert.equal(await imageSource({ sub: "politics", url: scmpStory }, options), scmpImage);
  assert.deepEqual(requests, [scmpFeed]);
});

const apInternational = "https://flipboard.com/@associatedpress/international-news-miluvhmaz.rss";
const headline = "Officials say 17 roads closed after winter storm in the capital";
const syndicated = {
  url: "https://www.thecanadianpressnews.ca/world/officials-say-17-roads-closed-after-winter-storm-in-the-capital/article_12345678-abcd-1234-9876-123456789abc.html",
  title: headline, created_utc: Date.parse("2026-12-23T12:00:00Z") / 1000, sub: "worldnews",
};
const wireStory = apStory.replace("dengue-update", "snow-storm");
const wireItem = item(wireStory, '<title>' + headline + '</title><pubDate>Wed, 23 Dec 2026 09:00:00 GMT</pubDate>' +
  '<description>EXAMPLE (AP) — Local officials confirmed the closures.</description>' + media(apImage, 980));

function wireRun(body = wireItem, budget = 1, status = 200) {
  const requests = [];
  const options = {
    ...scheduled,
    takePublisherRequest: () => budget-- > 0,
    fetchArticleImageImpl: async url => { requests.push(url); return ""; },
    fetchImpl: async (url, request) => {
      requests.push(url);
      assert.equal(request.redirect, "manual");
      return { ...xml(body, "http://search.yahoo.com/mrss/"), ok: status === 200, status };
    },
  };
  return { requests, resolve: changes => imageSource({ ...syndicated, ...changes }, options) };
}

test("Canadian Press World matches an exact recent AP wire headline and caches the feed", async () => {
  const run = wireRun();
  assert.equal(await run.resolve(), apImage);
  assert.equal(await run.resolve({ url: syndicated.url + "?source=share" }), apImage);
  assert.equal(await run.resolve({ title: headline.replace("17", "10"), url: syndicated.url.replace("17", "10") }), "");
  assert.deepEqual(run.requests, [apInternational]);
});

test("Canadian Press World skips nonmatching slugs, invalid dates and exhausted budgets", async () => {
  const run = wireRun();
  for (const changes of [
    { title: headline.replace("17", "10") }, { url: syndicated.url.replace(".html", "/other") },
    { created_utc: undefined }, { title: "Short title" }, { url: syndicated.url.replace("https:", "http:") },
  ]) assert.equal(await run.resolve(changes), "");
  assert.deepEqual(run.requests, []);
  const denied = wireRun(wireItem, 0);
  assert.equal(await denied.resolve(), "");
  assert.deepEqual(denied.requests, []);
});

test("Canadian Press World rejects uncredited or unavailable wire entries without article requests", async () => {
  const uncredited = wireRun(wireItem.replace("(AP)", ""));
  assert.equal(await uncredited.resolve(), "");
  assert.deepEqual(uncredited.requests, [apInternational]);

  const redirected = wireRun(wireItem, 2, 301);
  assert.equal(await redirected.resolve(), "");
  assert.equal(await redirected.resolve(), "");
  assert.deepEqual(redirected.requests, [apInternational]);
});

const newsdaySlug = "harbor-bridge-freight-reopening";
const newsdayPost = {
  thumbnail: "https://assets.projects.newsday.com/logos/nd-fb-share-logo-600x315.jpg",
  url: `https://www.newsday.com/news/nation/${newsdaySlug}-p12345`,
  title: "Freight trains will return to the harbor bridge after five years of repairs",
  created_utc: Date.parse("2026-12-23T12:00:00Z") / 1000,
  sub: "worldnews",
};
const newsdayApPost = {
  url: `https://apnews.com/article/${newsdaySlug}-0123456789abcdef0123456789abcdef`,
  title: "Harbor bridge to reopen for freight trains after major repairs",
  sub: "worldnews",
};
const newsdayImage = "https://ic-cdn.flipboard.com/apnews.com/0123456789abcdef0123456789abcdef01234567/_xlarge.png";
const newsdayItem = item(newsdayApPost.url + "?utm_source=flipboard",
  `<title>${newsdayPost.title}</title><pubDate>Wed, 23 Dec 2026 11:45:00 GMT</pubDate>` +
  "<description>EXAMPLE (AP) — Officials announced the opening date.</description>" + media(newsdayImage, 1200));

function newsdayRun({ body = newsdayItem, budget = 1, status = 200 } = {}) {
  const requests = [];
  const options = {
    ...scheduled,
    takePublisherRequest: () => requests.length < budget,
    fetchImpl: async (url, request) => {
      requests.push(url);
      assert.equal(request.redirect, "manual");
      if (status === 0) throw new Error("Synthetic feed failure");
      return { ...xml(body, "http://search.yahoo.com/mrss/"), ok: status === 200, status };
    },
    fetchArticleImageImpl: async url => { requests.push(url); return ""; },
  };
  return { requests, resolve: (post = newsdayPost) => imageSource(post, options) };
}

test("Newsday and AP share AP Top Stories within one AP lookup in either order", async () => {
  assert.equal(publisherBudgetUrl(newsdayPost.url, newsdayPost.thumbnail), "https://apnews.com");
  for (const posts of [[newsdayPost, newsdayApPost], [newsdayApPost, newsdayPost]]) {
    const run = newsdayRun();
    for (const post of posts) {
      assert.equal(await run.resolve({ ...post, url: post.url + "?ref=share" }), newsdayImage);
    }
    assert.equal(await run.resolve({ ...newsdayPost, sub: "news" }), newsdayImage);
    assert.deepEqual(run.requests, [apTop]);
  }
});

test("Newsday keeps article lookups for cards without the generic logo", async () => {
  for (const thumbnail of [undefined, "https://example.org/preview.jpg?width=140"]) {
    const run = newsdayRun();
    assert.equal(publisherBudgetUrl(newsdayPost.url, thumbnail), newsdayPost.url);
    assert.equal(await run.resolve({ ...newsdayPost, thumbnail }), "");
    assert.deepEqual(run.requests, [newsdayPost.url]);
  }
});

test("Newsday requires a valid article, long headline and post timestamp", async () => {
  for (const changes of [
    { url: newsdayPost.url.replace("https:", "http:") },
    { url: newsdayPost.url.replace("/nation/", "/local/") },
    { url: newsdayPost.url.replace("www.newsday.com", "www.newsday.com.example") },
    { url: newsdayPost.url.replace(newsdaySlug, "harbor-bridge-freight") },
    { url: newsdayPost.url.replace("p12345", "P12345") },
    { url: newsdayPost.url.replace("p12345", "p123456") },
    { title: "One two three four five six seven eight" },
    { title: "International authorities investigate infrastructure transportation closures" },
    { created_utc: undefined },
  ]) {
    const run = newsdayRun();
    assert.equal(await run.resolve({ ...newsdayPost, ...changes }), "", JSON.stringify(changes));
    assert.equal(run.requests.includes(apTop), false);
  }
});

test("Newsday accepts AP wire timestamps from exactly zero through 24 hours old", async () => {
  const run = newsdayRun();
  const published = Date.parse("2026-12-23T11:45:00Z") / 1000;
  for (const [seconds, expected] of [[0, newsdayImage], [86400, newsdayImage], [-1, ""], [86401, ""]]) {
    assert.equal(await run.resolve({ ...newsdayPost, created_utc: published + seconds }), expected);
  }
  assert.deepEqual(run.requests, [apTop]);
});

test("Newsday rejects ambiguous or unrelated wire entries and unsafe photos", async () => {
  for (const [scenario, body] of [
    ["duplicate item", newsdayItem + newsdayItem],
    ["duplicate title", newsdayItem.replace("</title>", "</title><title>Another headline</title>")],
    ["shortened headline", newsdayItem.replace(" of repairs</title>", "</title>")],
    ["changed headline", newsdayItem.replace("five years", "four years")],
    ["changed slug", newsdayItem.replace(newsdaySlug, "harbor-bridge-freight-closure")],
    ["missing AP credit", newsdayItem.replace("(AP)", "")],
    ["invalid publication time", newsdayItem.replace("11:45:00 GMT", "unknown")],
    ["non-AP story", newsdayItem.replace("apnews.com/article", "example.com/article")],
    ["invalid AP id", newsdayItem.replace("0123456789abcdef0123456789abcdef", "012345")],
    ["untrusted image path", newsdayItem.replace("/apnews.com/", "/example.com/")],
    ["untrusted image host", newsdayItem.replace("ic-cdn.flipboard.com", "ic-cdn.flipboard.com.example")],
    ["multiple photos", newsdayItem.replace("</item>", media(newsdayImage, 640) + "</item>")],
  ]) {
    const run = newsdayRun({ body });
    assert.equal(await run.resolve(), "", scenario);
    assert.deepEqual(run.requests, [apTop], scenario);
  }
});

test("Newsday stops at the AP request cap and caches failed feed fetches", async () => {
  const denied = newsdayRun({ budget: 0 });
  assert.equal(await denied.resolve(), "");
  assert.deepEqual(denied.requests, []);
  const run = newsdayRun({ status: 0, budget: 3 });
  assert.equal(await run.resolve(), "");
  assert.equal(await run.resolve(newsdayApPost), "");
  assert.equal(await run.resolve(), "");
  assert.deepEqual(run.requests, [apTop]);
});
